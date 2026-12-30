use chrono::{Local, TimeZone};
use serde_json::{json, Value};

pub(crate) fn summarize(response: &Value) -> Value {
    let primary = &response["rate_limit"]["primary_window"];
    let secondary = &response["rate_limit"]["secondary_window"];
    let windows = [primary, secondary];
    let five_hour = windows
        .iter()
        .copied()
        .find(|v| v["limit_window_seconds"].as_i64() == Some(18000))
        .or_else(|| (primary["limit_window_seconds"].as_i64() != Some(604800)).then_some(primary));
    let weekly = windows
        .iter()
        .copied()
        .find(|v| v["limit_window_seconds"].as_i64() == Some(604800))
        .or_else(|| (!secondary.is_null() && Some(secondary) != five_hour).then_some(secondary));
    let left = |v: &Value| {
        v["used_percent"]
            .as_f64()
            .filter(|v| v.is_finite())
            .map(|used| (100.0 - used).clamp(0.0, 100.0))
    };
    let reset = |v: &Value| {
        v["reset_at"]
            .as_i64()
            .and_then(|v| Local.timestamp_opt(v, 0).single())
            .map(|v| v.format("%m-%d %H:%M").to_string())
    };
    let resets: Vec<String> = [five_hour.and_then(reset), weekly.and_then(reset)]
        .into_iter()
        .flatten()
        .collect();
    json!({
        "plan": response["plan_type"].as_str().unwrap_or("-"),
        "primaryLeft": five_hour.and_then(left),
        "primaryResetAt": five_hour.and_then(|window| window["reset_at"].as_i64()),
        "secondaryLeft": weekly.and_then(left),
        "reset": if resets.is_empty() { "-".to_string() } else { resets.join(" | ") }
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn weekly_only_plan_has_no_five_hour_window_or_duplicate_reset() {
        let summary = summarize(&json!({"plan_type":"prolite", "rate_limit":{
            "primary_window":{"limit_window_seconds":604800,"used_percent":20,"reset_at":1800000000},
            "secondary_window":null
        }}));
        assert_eq!(summary["primaryLeft"], Value::Null);
        assert_eq!(summary["primaryResetAt"], Value::Null);
        assert_eq!(summary["secondaryLeft"], 80.0);
        assert!(!summary["reset"].as_str().unwrap().contains(" | "));
        assert_ne!(summary["reset"], "-");
    }
    #[test]
    fn usage_windows_are_selected_by_duration_even_when_swapped() {
        let summary = summarize(&json!({"plan_type":"plus", "rate_limit":{
            "primary_window":{"limit_window_seconds":604800,"used_percent":20},
            "secondary_window":{"limit_window_seconds":18000,"used_percent":30,"reset_at":1800000000}
        }}));
        assert_eq!(summary["primaryLeft"], 70.0);
        assert_eq!(summary["secondaryLeft"], 80.0);
        assert_eq!(summary["primaryResetAt"], 1800000000);
        assert_eq!(summarize(&json!({}))["primaryLeft"], Value::Null);
    }
}
