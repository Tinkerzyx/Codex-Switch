use block2::{DynBlock, RcBlock};
use objc2::{define_class, msg_send, rc::Retained, runtime::{Bool, ProtocolObject}, ClassType};
use objc2_foundation::{NSError, NSObject, NSObjectProtocol, NSString};
use objc2_user_notifications::{
    UNAuthorizationOptions, UNMutableNotificationContent, UNNotification,
    UNNotificationPresentationOptions, UNNotificationRequest, UNUserNotificationCenter,
    UNUserNotificationCenterDelegate,
};
use std::{cell::RefCell, sync::mpsc, time::Duration};

define_class!(
    #[unsafe(super(NSObject))]
    #[name = "CodexSwitchQuotaNotificationDelegate"]
    struct QuotaNotificationDelegate;
    unsafe impl NSObjectProtocol for QuotaNotificationDelegate {}
    unsafe impl UNUserNotificationCenterDelegate for QuotaNotificationDelegate {
        #[unsafe(method(userNotificationCenter:willPresentNotification:withCompletionHandler:))]
        fn present(&self, _center: &UNUserNotificationCenter, _notification: &UNNotification,
            completion: &DynBlock<dyn Fn(UNNotificationPresentationOptions)>) {
            completion.call((UNNotificationPresentationOptions::Banner | UNNotificationPresentationOptions::List,));
        }
    }
);

thread_local! {
    // UNUserNotificationCenter holds a weak delegate; retain it for the app lifetime.
    static DELEGATE: RefCell<Option<Retained<QuotaNotificationDelegate>>> = const { RefCell::new(None) };
}

pub(crate) fn initialize() {
    DELEGATE.with(|slot| {
        let delegate: Retained<QuotaNotificationDelegate> = unsafe { msg_send![QuotaNotificationDelegate::class(), new] };
        UNUserNotificationCenter::currentNotificationCenter().setDelegate(Some(ProtocolObject::from_ref(&*delegate)));
        *slot.borrow_mut() = Some(delegate);
    });
}

pub(crate) fn request_permission() -> Result<(), String> {
    let (tx, rx) = mpsc::channel();
    let completion = RcBlock::new(move |granted: Bool, error: *mut NSError| {
        let result = if !error.is_null() {
            Err(unsafe { (&*error).localizedDescription().to_string() })
        } else if granted.as_bool() { Ok(()) }
        else { Err("请在 macOS 系统设置 → 通知 → Codex Switch 中允许通知".into()) };
        let _ = tx.send(result);
    });
    UNUserNotificationCenter::currentNotificationCenter().requestAuthorizationWithOptions_completionHandler(
        UNAuthorizationOptions::Alert, &completion);
    rx.recv_timeout(Duration::from_secs(120)).map_err(|e| e.to_string())?
}

pub(crate) fn send(title: &str, body: &str) -> Result<(), String> {
    let content = UNMutableNotificationContent::new();
    content.setTitle(&NSString::from_str(title));
    content.setBody(&NSString::from_str(body));
    let request = UNNotificationRequest::requestWithIdentifier_content_trigger(
        &NSString::from_str(&uuid::Uuid::new_v4().to_string()), &content, None);
    let (tx, rx) = mpsc::channel();
    let completion = RcBlock::new(move |error: *mut NSError| {
        let result = if error.is_null() { Ok(()) }
        else { Err(unsafe { (&*error).localizedDescription().to_string() }) };
        let _ = tx.send(result);
    });
    UNUserNotificationCenter::currentNotificationCenter().addNotificationRequest_withCompletionHandler(&request, Some(&completion));
    rx.recv_timeout(Duration::from_secs(10)).map_err(|e| e.to_string())?
}
