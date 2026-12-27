//! Public timeline retrieval. HTTP 200 alone does not mean a current timeline.
use crate::{html_to_plain_text, social_post_timestamp, SocialPost, TiboTimeline};
use reqwest::blocking::Client;
use serde::{Deserialize, Serialize};
use std::{collections::BTreeMap, io::Read, thread, time::Duration};

// Public RSS endpoints advertised by the operator: github.com/4cuck/teapawt.
const RSS_URLS: &[&str] = &[
    "https://nitter.perennialte.ch/thsottiaux/rss",
    "https://nitter.cf/thsottiaux/rss",
    "https://teapaw.org/thsottiaux/rss",
];
const MAX_RESPONSE_BYTES: u64 = 2 * 1024 * 1024;
pub(crate) const STALE_AFTER_SECONDS: i64 = 7 * 86400;

#[derive(Deserialize)]
struct Feed {
    channel: Channel,
}
#[derive(Deserialize)]
struct Channel {
    #[serde(rename = "item", default)]
    items: Vec<Item>,
}
#[derive(Deserialize)]
struct Item {
    link: String,
    #[serde(default)]
    title: String,
    #[serde(default)]
    description: String,
    #[serde(default)]
    creator: String,
}

pub(crate) fn parse_rss(xml: &str) -> Result<Vec<SocialPost>, String> {
    let feed: Feed =
        quick_xml::de::from_str(xml).map_err(|e| format!("Invalid timeline RSS: {e}"))?;
    let mut posts = Vec::new();
    for item in feed.channel.items {
        let Ok(link) = tauri::Url::parse(&item.link) else {
            continue;
        };
        let path: Vec<_> = link.path().trim_matches('/').split('/').collect();
        if !matches!(link.scheme(), "https" | "http")
            || path.len() != 3
            || !path[0].eq_ignore_ascii_case("thsottiaux")
            || path[1] != "status"
            || path[2].is_empty()
            || !path[2].bytes().all(|c| c.is_ascii_digit())
            || !item
                .creator
                .trim()
                .trim_start_matches('@')
                .eq_ignore_ascii_case("thsottiaux")
        {
            continue;
        }
        // RSS descriptions may append a quoted tweet. Only the author's own text
        // belongs in the ticker or in the reset detector.
        let lower = item.description.to_ascii_lowercase();
        let end = [lower.find("<blockquote"), lower.find("<hr")]
            .into_iter()
            .flatten()
            .min()
            .unwrap_or(item.description.len());
        let mut text = html_to_plain_text(&item.description[..end]);
        if text.is_empty() {
            text = item.title.split_whitespace().collect::<Vec<_>>().join(" ");
        }
        if text.is_empty() {
            continue;
        }
        let mut post = SocialPost {
            text,
            url: format!("https://x.com/thsottiaux/status/{}", path[2]),
            created_at: None,
        };
        post.created_at = social_post_timestamp(&post)
            .and_then(|timestamp| chrono::DateTime::from_timestamp(timestamp, 0))
            .map(|date| date.to_rfc3339());
        posts.push(post);
    }
    if posts.is_empty() {
        Err("RSS did not contain any posts by @thsottiaux.".into())
    } else {
        Ok(posts)
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Attempt {
    source: String,
    latest_post_at: Option<i64>,
    latest_post_url: Option<String>,
    error: Option<String>,
}

fn request(client: &Client, url: &str) -> Result<String, String> {
    match request_once(client, url) {
        Err(error) if error.contains("timeout") || error.contains("connection failed") || error.contains("network or TLS error") => request_once(client, url),
        result => result,
    }
}

fn request_once(client: &Client, url: &str) -> Result<String, String> {
    let response = client
        .get(url)
        .header(
            reqwest::header::ACCEPT,
            "application/rss+xml,application/xml,text/html;q=0.8",
        )
        .header(reqwest::header::CACHE_CONTROL, "no-cache")
        .header(reqwest::header::PRAGMA, "no-cache")
        .header(reqwest::header::ACCEPT_LANGUAGE, "en-US,en;q=0.9")
        .send()
        .map_err(|error| {
            let host = tauri::Url::parse(url).ok().and_then(|u| u.host_str().map(str::to_owned)).unwrap_or_default();
            format!("{host}: {}", if error.is_timeout() { "请求超时 / timeout" } else if error.is_connect() { "连接失败 / connection failed" } else { "网络或 TLS 请求失败 / network or TLS error" })
        })?;
    let status = response.status();
    if !status.is_success() {
        let host = tauri::Url::parse(url).ok().and_then(|u| u.host_str().map(str::to_owned)).unwrap_or_default();
        return Err(format!("{host}: HTTP {} ({})", status.as_u16(), match status.as_u16() {
            429 => "限流 / rate limited", 403 => "拒绝访问或人机验证 / access denied", 451 => "地区限制 / region restricted", _ => "消息源异常 / source error"
        }));
    }
    let mut body = String::new();
    response
        .take(MAX_RESPONSE_BYTES + 1)
        .read_to_string(&mut body)
        .map_err(|error| error.to_string())?;
    if body.len() as u64 > MAX_RESPONSE_BYTES {
        return Err("Timeline response is too large.".into());
    }
    Ok(body)
}

fn legacy_posts(client: &Client, url: &str, now: i64) -> Result<Vec<SocialPost>, String> {
    let mut page = request(client, url)?;
    if url.contains("syndication.twitter.com") {
        return crate::parse_tibo_posts(&page);
    }
    let mut posts = crate::parse_tibo_nitter_posts(&page)?;
    let mut visited = Vec::new();
    // Preserve the existing 24-hour reset-history scan on the HTML fallback.
    for _ in 0..10 {
        if crate::parse_tibo_nitter_posts_impl(&page, true).is_ok_and(|regular| {
            regular
                .iter()
                .filter_map(social_post_timestamp)
                .any(|time| time <= now - 86400)
        }) {
            break;
        }
        let Some(next) = crate::nitter_next_page(&page) else {
            break;
        };
        if visited.contains(&next) {
            break;
        }
        let Ok(html) = request(client, next.as_str()) else {
            break;
        };
        let Ok(older) = crate::parse_tibo_nitter_posts(&html) else {
            break;
        };
        visited.push(next);
        posts.extend(older);
        page = html;
    }
    Ok(posts)
}

fn merge_source(
    source: &str,
    result: Result<Vec<SocialPost>, String>,
    now: i64,
    posts: &mut BTreeMap<String, SocialPost>,
    attempts: &mut Vec<Attempt>,
) {
    let result = result.and_then(|items| {
        let items: Vec<_> = items
            .into_iter()
            .filter(|post| social_post_timestamp(post).is_some_and(|time| time <= now + 300))
            .collect();
        if items.is_empty() {
            Err("Timeline has no valid, non-future posts.".into())
        } else {
            Ok(items)
        }
    });
    match result {
        Ok(items) => {
            let latest = items.iter().max_by_key(|post| social_post_timestamp(post));
            attempts.push(Attempt {
                source: source.into(),
                latest_post_at: latest.and_then(social_post_timestamp),
                latest_post_url: latest.map(|post| post.url.clone()),
                error: None,
            });
            for post in items {
                posts.entry(post.url.clone()).or_insert(post);
            }
        }
        Err(error) => attempts.push(Attempt {
            source: source.into(),
            latest_post_at: None,
            latest_post_url: None,
            error: Some(error),
        }),
    }
}

fn fetch_sources(
    client: &Client,
    rss_urls: &[&str],
    legacy_urls: &[&str],
    now: i64,
) -> (Result<TiboTimeline, String>, Vec<Attempt>) {
    let mut posts = BTreeMap::new();
    let mut attempts = Vec::new();
    // Compare both sources rather than accepting the first parseable old snapshot.
    let results = thread::scope(|scope| {
        let handles: Vec<_> = rss_urls
            .iter()
            .map(|url| {
                (
                    *url,
                    scope.spawn(move || request(client, url).and_then(|body| parse_rss(&body))),
                )
            })
            .collect();
        handles
            .into_iter()
            .map(|(url, handle)| {
                (
                    url,
                    handle
                        .join()
                        .unwrap_or_else(|_| Err("Timeline request worker failed.".into())),
                )
            })
            .collect::<Vec<_>>()
    });
    for (url, result) in results {
        merge_source(url, result, now, &mut posts, &mut attempts);
    }
    let recent = posts
        .values()
        .filter_map(social_post_timestamp)
        .max()
        .is_some_and(|time| time >= now - STALE_AFTER_SECONDS);
    if !recent {
        for url in legacy_urls {
            let result = legacy_posts(client, url, now);
            merge_source(url, result, now, &mut posts, &mut attempts);
        }
    }
    let result = crate::summarize_tibo_timeline(posts.into_values().collect(), now)
        .map(|mut timeline| {
            if timeline.stale {
                timeline.refresh_warning = Some(format!("来源只返回较早消息 / sources returned older posts. {}", attempts.iter().filter_map(|a| a.error.as_deref()).collect::<Vec<_>>().join("; ")));
            }
            timeline.source = attempts
                .iter()
                .find(|attempt| {
                    attempt.latest_post_url.as_deref() == Some(timeline.latest_post.url.as_str())
                })
                .map(|attempt| attempt.source.clone());
            timeline
        })
        .map_err(|_| {
            format!(
                "Could not load Tibo's timeline: {}",
                attempts
                    .iter()
                    .filter_map(|attempt| attempt.error.as_deref())
                    .collect::<Vec<_>>()
                    .join("; ")
            )
        });
    (result, attempts)
}

pub(crate) fn fetch() -> Result<TiboTimeline, String> {
    // Reuse Windows registry/macOS system proxy handling from other HTTP requests.
    let client = super::http::client_builder()?.timeout(Duration::from_secs(15))
        .connect_timeout(Duration::from_secs(5))
        .user_agent("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/140.0 Safari/537.36")
        .build().map_err(|error| error.to_string())?;
    let now = chrono::Utc::now().timestamp();
    let legacy = [crate::TIBO_NITTER_URL, crate::TIBO_TIMELINE_URLS[0]];
    let (result, attempts) = fetch_sources(&client, RSS_URLS, &legacy, now);
    let diagnostic = serde_json::json!({"version": env!("CARGO_PKG_VERSION"), "checkedAt": now,
        "sources": attempts, "timeline": result.as_ref().ok(), "error": result.as_ref().err()});
    let directory = crate::diagnostics_dir();
    if std::fs::create_dir_all(&directory).is_ok() {
        let _ = std::fs::write(directory.join("tibo-timeline.json"), diagnostic.to_string());
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    fn id(timestamp: i64) -> String {
        (((timestamp * 1000 - 1_288_834_974_657) as u64) << 22).to_string()
    }
    fn item(author: &str, timestamp: i64, description: &str) -> String {
        format!("<item><title>fallback</title><dc:creator>@{author}</dc:creator><description><![CDATA[{description}]]></description><link>https://nitter.cf/{author}/status/{}</link></item>", id(timestamp))
    }
    fn feed(items: &str) -> String {
        format!(
            "<rss xmlns:dc=\"http://purl.org/dc/elements/1.1/\"><channel>{items}</channel></rss>"
        )
    }

    #[test]
    fn failed_source_reports_host_status_and_reason() {
        use std::{io::{Read, Write}, net::TcpListener};
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/rss", listener.local_addr().unwrap());
        let server = thread::spawn(move || {
            let (mut socket, _) = listener.accept().unwrap();
            socket.set_read_timeout(Some(Duration::from_secs(3))).unwrap();
            let mut buf = [0; 4096];
            socket.read(&mut buf).unwrap();
            socket.write_all(b"HTTP/1.1 429 Too Many Requests\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").unwrap();
        });
        let client = Client::builder().no_proxy().build().unwrap();
        let (result, attempts) = fetch_sources(&client, &[url.as_str()], &[], chrono::Utc::now().timestamp());
        let error = result.unwrap_err();
        assert!(error.contains("HTTP 429"));
        assert!(error.contains("限流"));
        assert!(attempts[0].error.as_ref().unwrap().contains("127.0.0.1"));
        server.join().unwrap();
    }

    #[test]
    fn rss_keeps_only_author_text_and_decodes_dates_entities_and_cdata() {
        let timestamp = 1_796_105_630;
        let xml = feed(&(item("thsottiaux", timestamp, "<p>We&#x27;re back &amp; ready</p><hr/><blockquote>Someone else: reset</blockquote>")
            + &item("other_user", timestamp + 10, "Not the author")));
        let posts = parse_rss(&xml).unwrap();
        assert_eq!(posts.len(), 1);
        assert_eq!(posts[0].text, "We're back & ready");
        assert_eq!(social_post_timestamp(&posts[0]), Some(timestamp));
        assert!(posts[0].created_at.as_deref().unwrap().ends_with("+00:00"));
        assert!(!posts[0].text.contains("reset"));
        assert!(parse_rss("<html>challenge</html>").is_err());
        assert!(parse_rss(&feed(&item("other_user", timestamp, "wrong"))).is_err());
    }

    #[test]
    fn newer_source_wins_when_first_returns_successful_stale_xml() {
        use std::{
            io::{Read, Write},
            net::TcpListener,
        };
        let now = 1_796_200_000;
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let server = thread::spawn(move || {
            for _ in 0..3 {
                let (mut socket, _) = listener.accept().unwrap();
                socket
                    .set_read_timeout(Some(Duration::from_secs(3)))
                    .unwrap();
                let mut bytes = [0; 4096];
                let count = socket.read(&mut bytes).unwrap();
                let request = String::from_utf8_lossy(&bytes[..count]);
                assert!(request
                    .to_ascii_lowercase()
                    .contains("cache-control: no-cache"));
                let (status, body) = if request.starts_with("GET /fail ") {
                    ("503 Unavailable", String::new())
                } else if request.starts_with("GET /old ") {
                    (
                        "200 OK",
                        feed(&item("thsottiaux", now - 400 * 86400, "old snapshot")),
                    )
                } else {
                    (
                        "200 OK",
                        feed(
                            &(item("thsottiaux", now - 100, "Current post")
                                + &item("thsottiaux", now - 1000, "reset yesterday")),
                        ),
                    )
                };
                write!(
                    socket,
                    "HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                )
                .unwrap();
            }
        });
        let urls: Vec<_> = ["old", "fail", "fresh"]
            .into_iter()
            .map(|path| format!("http://{address}/{path}"))
            .collect();
        let borrowed: Vec<_> = urls.iter().map(String::as_str).collect();
        let client = Client::builder()
            .no_proxy()
            .timeout(Duration::from_secs(4))
            .build()
            .unwrap();
        let (timeline, attempts) = fetch_sources(&client, &borrowed, &[], now);
        let timeline = timeline.unwrap();
        assert_eq!(timeline.latest_post.text, "Current post");
        assert_eq!(timeline.reset_post_at, Some(now - 1000));
        assert!(!timeline.stale);
        assert_eq!(timeline.source.as_deref(), Some(urls[2].as_str()));
        assert_eq!(
            attempts
                .iter()
                .filter(|attempt| attempt.error.is_some())
                .count(),
            1
        );
        server.join().unwrap();
    }

    #[test]
    fn unknown_ownership_future_posts_and_old_only_timelines_do_not_look_current() {
        let now = 1_796_200_000;
        let mut posts = BTreeMap::new();
        let mut attempts = Vec::new();
        merge_source(
            "future",
            parse_rss(&feed(&item("thsottiaux", now + 3600, "Future"))),
            now,
            &mut posts,
            &mut attempts,
        );
        assert!(posts.is_empty());
        assert!(attempts[0].error.is_some());
        let unknown = format!("<item><title>Unknown author</title><link>https://nitter.cf/thsottiaux/status/{}</link></item>", id(now));
        assert!(parse_rss(&feed(&unknown)).is_err());
        merge_source(
            "old",
            parse_rss(&feed(&item("thsottiaux", now - 400 * 86400, "Old"))),
            now,
            &mut posts,
            &mut attempts,
        );
        let timeline = crate::summarize_tibo_timeline(posts.into_values().collect(), now).unwrap();
        assert!(timeline.stale);
        assert_eq!(timeline.reset_post_at, None);
    }

    #[test]
    fn legacy_embeds_do_not_promote_quotes_or_another_authors_post() {
        let html = r#"<script id="__NEXT_DATA__">{"props":{"pageProps":{"timeline":{"entries":[
          {"tweet":{"id_str":"100","full_text":"Own post","user":{"screen_name":"thsottiaux"},"quoted_status":{"id_str":"900","full_text":"reset by another author","user":{"screen_name":"someone"}}}},
          {"tweet":{"id_str":"800","full_text":"Unrelated post","user":{"screen_name":"someone"}}}
        ]}}}}</script>"#;
        let posts = crate::parse_tibo_posts(html).unwrap();
        assert_eq!(posts.len(), 1);
        assert_eq!(posts[0].text, "Own post");
        assert!(posts[0].url.ends_with("/100"));
    }
}
