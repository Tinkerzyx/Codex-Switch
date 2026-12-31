use serde_json::{json, Value};

const AUTH_CLAIMS: &str = "https://api.openai.com/auth";
const PROFILE_CLAIMS: &str = "https://api.openai.com/profile";

fn text(value: &Value, key: &str) -> Option<String> {
    value[key]
        .as_str()
        .map(str::trim)
        .filter(|v| !v.is_empty())
        .map(str::to_owned)
}

pub(crate) fn check_expiry(auth: &Value) -> Result<(), String> {
    let payload = auth["tokens"]["access_token"]
        .as_str()
        .and_then(crate::decode_jwt_payload);
    if payload
        .as_ref()
        .and_then(|v| v["exp"].as_i64())
        .is_some_and(|expiry| expiry <= chrono::Utc::now().timestamp())
    {
        return Err(
            "Access token 已过期，请重新导入 / Access token expired; import a new token.".into(),
        );
    }
    Ok(())
}

/// Normalize credentials for local quota queries only. Never invent OAuth tokens.
pub(crate) fn prepare(
    raw: &str,
    resolve_pat: impl FnOnce(&str) -> Result<Value, String>,
) -> Result<String, String> {
    let raw = raw.trim().trim_start_matches('\u{feff}').trim();
    let parsed: Value = serde_json::from_str(raw).unwrap_or_else(|_| Value::String(raw.into()));
    let token = parsed
        .as_str()
        .map(str::trim)
        .filter(|v| !v.is_empty())
        .map(str::to_owned)
        .or_else(|| text(&parsed["tokens"], "access_token"))
        .or_else(|| text(&parsed, "access_token"))
        .or_else(|| text(&parsed, "accessToken"))
        .ok_or(
            "请粘贴 access token 或包含它的 JSON / Paste an access token or JSON containing it.",
        )?;
    let mut auth = if parsed.is_object() {
        parsed
    } else {
        json!({})
    };
    let supplied_account = text(&auth["tokens"], "account_id")
        .or_else(|| text(&auth, "chatgpt_account_id"))
        .or_else(|| text(&auth, "account_id"))
        .or_else(|| text(&auth["account"], "id"));
    let (identity, mode) = if token.starts_with("at-") {
        let identity = resolve_pat(&token)?;
        for field in [
            "email",
            "chatgpt_user_id",
            "chatgpt_account_id",
            "chatgpt_plan_type",
        ] {
            if text(&identity, field).is_none() {
                return Err(
                    "Token 身份接口缺少账户信息 / Token identity response is incomplete.".into(),
                );
            }
        }
        (identity, "personalAccessToken")
    } else {
        let payload = (token.split('.').count() == 3)
            .then(|| crate::decode_jwt_payload(&token))
            .flatten()
            .filter(Value::is_object)
            .ok_or("无法识别 access token，请检查粘贴内容 / Unrecognized access token.")?;
        let id = auth["tokens"]["id_token"]
            .as_str()
            .and_then(crate::decode_jwt_payload)
            .unwrap_or(Value::Null);
        let identity = json!({
            "name": text(&id, "name").or_else(|| text(&payload, "name")),
            "email": text(&id, "email").or_else(|| text(&payload, "email"))
                .or_else(|| text(&payload[PROFILE_CLAIMS], "email")),
            "chatgpt_account_id": text(&payload[AUTH_CLAIMS], "chatgpt_account_id"),
            "chatgpt_user_id": text(&payload[AUTH_CLAIMS], "chatgpt_user_id")
                .or_else(|| text(&payload[AUTH_CLAIMS], "user_id")).or_else(|| text(&payload, "sub")),
            "chatgpt_plan_type": text(&payload[AUTH_CLAIMS], "chatgpt_plan_type")
                .or_else(|| text(&id[AUTH_CLAIMS], "chatgpt_plan_type")),
        });
        (identity, "chatgpt")
    };
    let token_account = text(&identity, "chatgpt_account_id");
    if let (Some(actual), Some(supplied)) = (&token_account, &supplied_account) {
        if actual != supplied {
            return Err(
                "账户标识与 Token 不一致 / Account identity does not match the token.".into(),
            );
        }
    }
    if !auth["tokens"].is_object() {
        auth["tokens"] = json!({});
    }
    auth["tokens"]["access_token"] = json!(token);
    if let Some(account) = token_account.or(supplied_account) {
        auth["tokens"]["account_id"] = json!(account);
    }
    auth["auth_mode"] = json!(mode);
    auth["codex_switch"] = identity;
    if mode == "personalAccessToken" {
        for key in [
            "id_token",
            "refresh_token",
            "expires_at",
            "expires_in",
            "client_id",
        ] {
            auth.as_object_mut().unwrap().remove(key);
            auth["tokens"].as_object_mut().unwrap().remove(key);
        }
    }
    check_expiry(&auth)?;
    serde_json::to_string_pretty(&auth).map_err(|_| "Cannot save imported credentials.".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    use base64::Engine;

    fn jwt(account: &str, expiry: i64) -> String {
        let value = json!({"exp":expiry, PROFILE_CLAIMS:{"email":"member@example.invalid"},
            AUTH_CLAIMS:{"chatgpt_account_id":account,"chatgpt_user_id":"member","chatgpt_plan_type":"team"}});
        let payload = base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(value.to_string());
        format!("e30.{payload}.fixture")
    }

    #[test]
    fn jwt_and_json_inputs_keep_workspace_identity_without_inventing_refresh_tokens() {
        let token = jwt("team-workspace", i64::MAX);
        for raw in [
            token.clone(),
            json!({"access_token":token}).to_string(),
            json!({"accessToken":token}).to_string(),
            json!({"tokens":{"access_token":token}}).to_string(),
        ] {
            let auth: Value =
                serde_json::from_str(&prepare(&raw, |_| panic!("JWT needs no whoami")).unwrap())
                    .unwrap();
            assert_eq!(auth["tokens"]["access_token"], token);
            assert_eq!(auth["tokens"]["account_id"], "team-workspace");
            assert_eq!(auth["codex_switch"]["email"], "member@example.invalid");
            assert!(auth["tokens"]["refresh_token"].is_null());
            assert!(auth["tokens"]["id_token"].is_null());
        }
        let other = jwt("personal-workspace", i64::MAX);
        let auth: Value =
            serde_json::from_str(&prepare(&other, |_| unreachable!()).unwrap()).unwrap();
        assert_eq!(auth["tokens"]["account_id"], "personal-workspace");
    }

    #[test]
    fn pat_uses_server_identity_and_propagates_validation_failure() {
        let raw = json!({"tokens":{"access_token":"at-synthetic", "refresh_token":"unused", "id_token":"unused"}}).to_string();
        let auth: Value = serde_json::from_str(&prepare(&raw, |token| {
            assert_eq!(token, "at-synthetic");
            Ok(json!({"email":"member@example.invalid","chatgpt_user_id":"member",
                "chatgpt_account_id":"team","chatgpt_plan_type":"plus","chatgpt_account_is_fedramp":false}))
        }).unwrap()).unwrap();
        assert_eq!(auth["auth_mode"], "personalAccessToken");
        assert_eq!(auth["tokens"]["account_id"], "team");
        assert!(auth["tokens"]["refresh_token"].is_null());
        assert!(auth["tokens"]["id_token"].is_null());
        assert_eq!(
            prepare("at-synthetic", |_| Err("HTTP 401".into())).unwrap_err(),
            "HTTP 401"
        );
        assert!(prepare("at-synthetic", |_| Ok(json!({}))).is_err());
    }

    #[test]
    fn expired_malformed_and_conflicting_credentials_are_rejected() {
        assert!(prepare(&jwt("team", 1), |_| unreachable!())
            .unwrap_err()
            .contains("expired"));
        for raw in [
            "",
            "{}",
            "{bad",
            "not-a-token",
            r#"{"OPENAI_API_KEY":"key"}"#,
        ] {
            assert!(prepare(raw, |_| unreachable!()).is_err());
        }
        assert!(prepare(
            &json!({"tokens":{"access_token":jwt("team", i64::MAX),"account_id":"personal"}})
                .to_string(),
            |_| unreachable!()
        )
        .is_err());
    }
}
