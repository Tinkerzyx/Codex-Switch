//! Relay credentials are scoped to the provider selected in this profile.
//! Never use desktop OAuth, follow redirects, or surface an upstream error body.
use reqwest::{blocking::Client, redirect::Policy, Url};
use serde::Serialize;
use serde_json::Value;
use std::{io::Read, time::Duration};

const TOKEN: &str = "experimental_bearer_token";

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct RelayUsage {
    balance: Option<String>,
    today_cost: Option<String>,
    today_tokens: Option<String>,
    expires_at: Option<String>,
}

fn provider(config: &toml::Table) -> Option<&toml::Table> {
    let providers = config
        .get("model_providers")
        .and_then(toml::Value::as_table);
    if let (Some(providers), Some(selected)) = (providers, config.get("model_provider")) {
        return providers.get(selected.as_str()?)?.as_table();
    }
    if config.contains_key(TOKEN) && config.contains_key("base_url") {
        return Some(config);
    }
    // Accept a single unambiguous section, never pair fields from different providers.
    let providers = providers?;
    if providers.len() == 1 {
        return providers.values().next()?.as_table();
    }
    None
}

pub(crate) fn has_relay_token(config: &toml::Table) -> bool {
    provider(config).is_some_and(|section| section.contains_key(TOKEN))
}

pub(crate) fn same_endpoint(left: &str, right: &str) -> bool {
    match (Endpoint::from_config(left), Endpoint::from_config(right)) {
        (Ok(left), Ok(right)) => left.url == right.url && left.token == right.token,
        _ => false,
    }
}

struct Endpoint {
    url: Url,
    token: String,
}

impl Endpoint {
    fn from_config(raw: &str) -> Result<Self, String> {
        let config: toml::Table = raw
            .trim_start_matches('\u{feff}')
            .parse()
            .map_err(|_| "中转站配置格式有误 / Invalid relay config.toml.".to_string())?;
        let section =
            provider(&config).ok_or("找不到当前服务商 / Missing or ambiguous relay provider.")?;
        let field = |name: &str| {
            section
                .get(name)
                .and_then(toml::Value::as_str)
                .map(str::trim)
                .filter(|v| !v.is_empty())
        };
        let base = field("base_url").ok_or("中转站缺少 base_url / Missing base_url.")?;
        let token = field(TOKEN)
            .filter(|token| token.bytes().all(|byte| byte.is_ascii_graphic()))
            .ok_or("缺少或无效的 experimental_bearer_token / Missing or invalid relay token.")?;
        let mut url =
            Url::parse(base).map_err(|_| "无效的 base_url / Invalid relay URL.".to_string())?;
        if url.scheme() != "https"
            || !url.username().is_empty()
            || url.password().is_some()
            || url.host().is_none()
            || url.query().is_some()
            || url.fragment().is_some()
        {
            return Err(
                "中转站须使用无附加参数的 HTTPS 地址 / Expected a plain HTTPS base_url.".into(),
            );
        }
        url.set_path(&format!("{}/usage", url.path().trim_end_matches('/')));
        Ok(Self {
            url,
            token: token.into(),
        })
    }

    fn fetch(self, client: Client) -> Result<RelayUsage, String> {
        let response = client.get(self.url)
            .bearer_auth(self.token)
            .header("Accept", "application/json")
            .send()
            .map_err(|e| if e.is_timeout() {
                "中转站用量查询超时 / Relay request timed out."
            } else {
                "中转站连接失败，请检查网络、代理或证书 / Check the relay connection, proxy and TLS."
            })?;
        let status = response.status();
        if !status.is_success() {
            return Err(format!(
                "中转站用量查询失败 / Relay usage HTTP {}.",
                status.as_u16()
            ));
        }
        // The endpoint can include a long daily/model history. Do not return or cache it.
        let mut bytes = Vec::new();
        response
            .take(4 * 1024 * 1024)
            .read_to_end(&mut bytes)
            .map_err(|_| "中转站响应读取失败 / Could not read relay response.")?;
        let body = serde_json::from_slice(&bytes)
            .map_err(|_| "中转站返回的 JSON 无效 / Invalid relay response.")?;
        summarize(&body)
    }
}

fn numeric(value: &Value) -> Option<String> {
    match value {
        Value::Number(n) => Some(n.to_string()),
        Value::String(s) if s.trim().parse::<f64>().is_ok_and(f64::is_finite) => {
            Some(s.trim().into())
        }
        _ => None,
    }
}

fn summarize(body: &Value) -> Result<RelayUsage, String> {
    let data = body
        .get("data")
        .filter(|v| v.is_object() && body.get("balance").is_none())
        .unwrap_or(body);
    let today = &data["usage"]["today"];
    // Quota-limited relay APIs report their remaining USD balance as
    // `remaining`. Do not interpret token/request quotas as money.
    let balance = numeric(&data["balance"]).or_else(|| {
        if data["mode"].as_str() == Some("quota_limited")
            && data["unit"].as_str().is_some_and(|unit| unit.eq_ignore_ascii_case("USD"))
            && data["isValid"].as_bool() == Some(true)
        {
            numeric(&data["remaining"])
        } else {
            None
        }
    });
    let today_cost = numeric(&today["actual_cost"]);
    let today_tokens = numeric(&today["total_tokens"]);
    if balance.is_none() && today_cost.is_none() && today_tokens.is_none() {
        return Err("中转站未返回有效用量 / Missing relay usage fields.".into());
    }
    let expires_at = match &data["expires_at"] {
        Value::Null => None,
        Value::Number(value) => Some(value.to_string()),
        Value::String(value) => Some(value.trim().to_owned()),
        _ => return Err("中转站到期时间格式有误 / Invalid relay expiration.".into()),
    };
    let expires_at = expires_at.filter(|s| {
        !matches!(
            s.to_ascii_lowercase().as_str(),
            "" | "0" | "-1" | "null" | "never" | "permanent" | "unlimited" | "永久"
        )
    });
    Ok(RelayUsage {
        balance,
        today_cost,
        today_tokens,
        expires_at,
    })
}

fn build_client(builder: reqwest::blocking::ClientBuilder) -> Result<Client, String> {
    builder
        .timeout(Duration::from_secs(8))
        .redirect(Policy::none())
        .build()
        .map_err(|_| "无法初始化中转站连接 / Failed to create relay client.".into())
}

pub(crate) fn usage(raw: &str) -> Result<RelayUsage, String> {
    let endpoint = Endpoint::from_config(raw)?;
    let builder =
        super::http::client_builder().map_err(|_| "中转站代理设置无效 / Invalid relay proxy.")?;
    endpoint.fetch(build_client(builder)?)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::{io::Write, net::TcpListener, thread};

    const RAW: &str = "model_provider = 'OpenAI'\n[model_providers.other]\nbase_url='https://unrelated.test/v1'\nexperimental_bearer_token='unrelated'\n[model_providers.OpenAI]\nbase_url='https://relay.test/custom/v1/'\nexperimental_bearer_token='sk-synthetic'\n";

    #[test]
    fn selected_provider_keeps_the_entire_base_path_and_never_borrows_a_token() {
        for suffix in ["", "/", "//"] {
            let raw = RAW.replace("v1/'", &format!("v1{suffix}'"));
            let endpoint = Endpoint::from_config(&raw).unwrap();
            assert_eq!(endpoint.url.as_str(), "https://relay.test/custom/v1/usage");
            assert_eq!(endpoint.token, "sk-synthetic");
        }
        for bad in [
            RAW.replace("token='sk-synthetic'", "token=''"),
            RAW.replace("provider = 'OpenAI'", "provider = 'missing'"),
            RAW.replace("https://relay.test", "http://relay.test"),
            RAW.replace("https://relay.test", "https://user:password@relay.test"),
            RAW.replace("/custom/v1/", "/custom/v1/?q=secret"),
            format!("{RAW}[bad TOML"),
        ] {
            let error = Endpoint::from_config(&bad).err().unwrap();
            assert!(!error.contains("sk-synthetic") && !error.contains("secret"));
        }
    }

    #[test]
    fn four_fields_only_with_zero_precision_and_expiry() {
        let mut body = json!({"balance":"10.9900","remaining":3,"usage":{"today":{"actual_cost":0,"total_tokens":567890,"requests":42},"total":{"actual_cost":77}},"daily_usage":["extra"]});
        for expiry in [
            Value::Null,
            json!("永久"),
            json!("never"),
            json!(0),
            json!("2027-01-01T09:00:00Z"),
            json!(1800000000),
        ] {
            body["expires_at"] = expiry.clone();
            let result = serde_json::to_value(summarize(&json!({"data":body})).unwrap()).unwrap();
            let expected = if expiry == json!(1800000000) {
                json!("1800000000")
            } else if expiry == json!("2027-01-01T09:00:00Z") {
                expiry
            } else {
                Value::Null
            };
            assert_eq!(
                result,
                json!({"balance":"10.9900","todayCost":"0","todayTokens":"567890","expiresAt":expected})
            );
        }
        assert!(summarize(&json!({"message":"error"})).is_err());
        assert!(summarize(&json!({"balance":0}))
            .unwrap()
            .expires_at
            .is_none());
    }

    #[test]
    fn valid_usd_quota_remaining_is_reported_as_balance() {
        let mut body = json!({"isValid": true, "mode": "quota_limited", "unit": "USD", "remaining": 0, "quota": {"remaining": 0}, "usage": {"today": {"actual_cost": 1.25, "total_tokens": 123}}});
        let result = serde_json::to_value(summarize(&body).unwrap()).unwrap();
        assert_eq!(result, json!({"balance":"0","todayCost":"1.25","todayTokens":"123","expiresAt":null}));
        body["balance"] = json!(8.5);
        assert_eq!(summarize(&body).unwrap().balance.as_deref(), Some("8.5"));
        body["balance"] = Value::Null;
        for (field, value) in [("unit", json!("tokens")), ("mode", json!("unlimited")), ("isValid", json!(false))] {
            let original = body[field].clone();
            body[field] = value;
            assert!(summarize(&body).unwrap().balance.is_none());
            body[field] = original;
        }
    }

    #[test]
    fn local_server_verifies_get_bearer_and_error_redaction() {
        for status in [200, 302, 401] {
            let server = TcpListener::bind("127.0.0.1:0").unwrap();
            let addr = server.local_addr().unwrap();
            let mut endpoint = Endpoint::from_config(RAW).unwrap();
            // Plain HTTP only for this loopback test. Production requires HTTPS.
            endpoint.url = Url::parse(&format!("http://{addr}{}", endpoint.url.path())).unwrap();
            let worker = thread::spawn(move || {
                let (mut stream, _) = server.accept().unwrap();
                stream
                    .set_read_timeout(Some(Duration::from_secs(3)))
                    .unwrap();
                let mut lines = std::io::BufReader::new(&stream);
                let mut headers = String::new();
                while !headers.ends_with("\r\n\r\n") {
                    assert!(std::io::BufRead::read_line(&mut lines, &mut headers).unwrap() > 0);
                }
                assert!(headers.starts_with("GET /custom/v1/usage HTTP/1.1\r\n"));
                assert!(headers
                    .to_ascii_lowercase()
                    .contains("authorization: bearer sk-synthetic\r\n"));
                let body = r#"{"balance":2.5,"internal":"sensitive"}"#;
                write!(stream, "HTTP/1.1 {status} test\r\nLocation: /redirect\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len()).unwrap();
            });
            let result = endpoint.fetch(build_client(Client::builder().no_proxy()).unwrap());
            worker.join().unwrap();
            if status == 200 {
                assert_eq!(result.unwrap().balance.as_deref(), Some("2.5"));
            } else {
                let error = result.err().unwrap();
                assert!(error.contains(&status.to_string()) && !error.contains("sensitive"));
            }
        }
    }
}
