use reqwest::blocking::Client;
use serde_json::{json, Value};
use std::time::Duration;

pub(crate) fn client() -> Result<Client, String> {
    client_builder()?
        .build()
        .map_err(|e| format!("Unable to initialize HTTP: {e}"))
}

pub(crate) fn client_builder() -> Result<reqwest::blocking::ClientBuilder, String> {
    let mut builder = Client::builder()
        .timeout(Duration::from_secs(30))
        .user_agent(format!("Codex-Switch/{}", env!("CARGO_PKG_VERSION")));
    let has_env_proxy = [
        "HTTP_PROXY",
        "HTTPS_PROXY",
        "ALL_PROXY",
        "http_proxy",
        "https_proxy",
        "all_proxy",
    ]
    .iter()
    .any(|key| std::env::var_os(key).is_some_and(|value| !value.is_empty()));
    if !has_env_proxy {
        if let Some(proxy) =
            crate::platform::system_proxy().and_then(|v| crate::parse_system_cli_proxy(&v))
        {
            builder = builder.proxy(reqwest::Proxy::all(proxy).map_err(|e| e.to_string())?);
        }
    }
    Ok(builder)
}

pub(crate) fn usage(access_token: &str, account_id: Option<&str>) -> Result<Value, String> {
    let mut request = client()?
        .get("https://chatgpt.com/backend-api/wham/usage")
        .bearer_auth(access_token)
        .header("Accept", "application/json")
        .header("Referer", "https://chatgpt.com/codex/settings/usage")
        .header("originator", "codex-desktop");
    if let Some(account_id) = account_id {
        request = request.header("ChatGPT-Account-Id", account_id);
    }
    let response = request.send().map_err(|_| {
        "Usage request failed. Check your connection and proxy settings.".to_string()
    })?;
    let status = response.status();
    if !status.is_success() {
        return Err(format!("Usage request returned HTTP {}.", status.as_u16()));
    }
    let response: Value = response
        .json()
        .map_err(|_| "Usage returned invalid JSON.".to_string())?;
    Ok(crate::core::usage::summarize(&response))
}

pub(crate) fn codex_pat_identity(access_token: &str) -> Result<Value, String> {
    let response = client()?
        .get("https://auth.openai.com/api/accounts/v1/user-auth-credential/whoami")
        .bearer_auth(access_token)
        .header("Accept", "application/json")
        .header("originator", "codex-desktop")
        .send()
        .map_err(|_| "Token 身份查询失败，请检查网络或代理 / Token identity request failed.".to_string())?;
    if !response.status().is_success() {
        return Err(format!("Token 身份查询返回 HTTP {} / Token identity request failed.", response.status().as_u16()));
    }
    response.json().map_err(|_| "Token 身份接口返回无效 JSON / Invalid token identity response.".into())
}

fn subscription_date(value: &Value) -> Option<String> {
    value.as_str().and_then(|raw| chrono::DateTime::parse_from_rfc3339(raw).ok())
        .map(|date| date.to_rfc3339())
}

fn active_until(subscription: &Value, account_id: &str) -> Option<String> {
    if subscription["account_id"].as_str().is_some_and(|id| id != account_id) {
        return None;
    }
    subscription_date(&subscription["active_until"])
}

fn account_expiry(value: &Value, account_id: &str) -> Option<String> {
    value["accounts"].as_object()?.iter().find_map(|(key, entry)| {
        let id = entry["account"]["account_id"].as_str().unwrap_or(key);
        (id == account_id).then(|| subscription_date(&entry["entitlement"]["expires_at"])).flatten()
    })
}

pub(crate) fn subscription_expiry(access_token: &str, account_id: &str) -> Result<Option<String>, String> {
    let client = client()?;
    let get = |url: &str| client.get(url).bearer_auth(access_token)
        .header("Accept", "application/json").header("ChatGPT-Account-Id", account_id)
        .header("originator", "codex-desktop").timeout(Duration::from_secs(12));
    // This is a metadata query using the existing token, not an OAuth token refresh.
    if let Ok(response) = get("https://chatgpt.com/backend-api/subscriptions")
        .query(&[("account_id", account_id)]).send() {
        if response.status().is_success() {
            if let Ok(value) = response.json::<Value>() {
                if let Some(date) = active_until(&value, account_id) { return Ok(Some(date)); }
            }
        }
    }
    let response = get("https://chatgpt.com/backend-api/accounts/check/v4-2023-04-27").send()
        .map_err(|_| "Subscription date request failed.".to_string())?;
    if !response.status().is_success() {
        return Err(format!("Subscription date request returned HTTP {}.", response.status().as_u16()));
    }
    let value: Value = response.json().map_err(|_| "Invalid subscription metadata.".to_string())?;
    Ok(account_expiry(&value, account_id))
}

#[cfg(test)]
mod subscription_tests {
    use super::*;
    #[test]
    fn subscription_metadata_uses_only_the_requested_workspace_and_its_billing_date() {
        let mut value = json!({
            "account_id": "team", "active_until": "2027-02-01T00:00:00Z",
            "expires_at": "2035-01-01T00:00:00Z", "exp": 1800000000
        });
        assert!(active_until(&value, "team").unwrap().starts_with("2027-02-01"));
        assert_eq!(active_until(&value, "personal"), None);
        value["active_until"] = Value::Null;
        assert_eq!(active_until(&value, "team"), None);
        value["active_until"] = json!("2027-03-01T00:00:00Z");
        assert!(active_until(&value, "team").unwrap().starts_with("2027-03-01"));
    }

    #[test]
    fn expiration_is_a_subscription_date_and_never_another_workspaces_date() {
        let value = json!({"accounts": {
            "default":{"account":{"account_id":"personal"},"entitlement":{"expires_at":"2027-01-01T00:00:00Z"}},
            "team":{"account":{"account_id":"team"},"entitlement":{"expires_at":"2027-02-01T00:00:00Z"}}
        }});
        assert!(account_expiry(&value,"team").unwrap().starts_with("2027-02-01"));
        assert!(account_expiry(&value,"personal").unwrap().starts_with("2027-01-01"));
        assert!(account_expiry(&value,"unknown").is_none());
        assert!(subscription_date(&json!(1800000000)).is_none());
        assert!(subscription_date(&json!("invalid")).is_none());
    }
}

pub(crate) fn payment(
    fetch_cashier: bool,
    product: &crate::StorePaymentProduct,
) -> Result<Value, String> {
    let client = client()?;
    let response = client.post(crate::CATFK_ORDER_URL)
        .header("Origin", "https://catfk.com").header("Referer", product.item_url)
        .json(&json!({"goods_key":product.goods_key,"quantity":1,"coupon_code":"","channel_id":1,
            "contact":"codex.switch@example.com","query_password":"","select_cards_ids":[],"extend":{}}))
        .send().map_err(|_| "Unable to create payment order.".to_string())?
        .error_for_status().map_err(|e| format!("Payment request failed: {}", e.status().map(|s| s.as_u16()).unwrap_or(0)))?;
    let order: Value = response
        .json()
        .map_err(|_| "Payment returned invalid JSON.".to_string())?;
    let payurl = order["data"]["payurl"]
        .as_str()
        .filter(|v| !v.is_empty())
        .ok_or_else(|| "Payment order did not contain a payment URL.".to_string())?;
    if order["code"].as_i64() != Some(1) {
        return Err("Payment provider rejected the order.".into());
    }
    let cashier = if fetch_cashier {
        client
            .get(payurl)
            .header("Referer", product.item_url)
            .send()
            .map_err(|_| "Unable to load payment page.".to_string())?
            .error_for_status()
            .map_err(|_| "Payment page returned an error.".to_string())?
            .text()
            .map_err(|_| "Unable to read payment page.".to_string())?
    } else {
        String::new()
    };
    let text = |value: &Value| {
        value
            .as_str()
            .map(str::to_string)
            .or_else(|| value.is_number().then(|| value.to_string()))
    };
    Ok(
        json!({"ok":true,"message":"Payment order created.","tradeNo":text(&order["data"]["trade_no"]).unwrap_or_default(),
        "totalAmount":text(&order["data"]["total_amount"]),"payurl":payurl,"cashierHtml":cashier}),
    )
}
