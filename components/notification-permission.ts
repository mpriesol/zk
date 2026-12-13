/** Read-only observation. Permission prompts belong to the user's enable click. */
export function watchNotificationPermission(
  onChange: (value: NotificationPermission) => void,
  browser: Window & typeof globalThis = window,
) {
  let stopped = false;
  let status: PermissionStatus | undefined;
  const read = () => {
    if (!stopped && browser.document.visibilityState !== "hidden")
      onChange(browser.Notification.permission);
  };
  browser.addEventListener("focus", read);
  browser.addEventListener("pageshow", read);
  browser.document.addEventListener("visibilitychange", read);
  read();
  // A browser can support Web Push without supporting this permission query.
  async function watchChanges() {
    try {
      const result = await browser.navigator.permissions?.query({
        name: "notifications",
      });
      if (stopped || !result) return;
      status = result;
      status.addEventListener("change", read);
      read();
    } catch {
      // Returning to the page and the manual check still work.
    }
  }
  void watchChanges();
  return () => {
    stopped = true;
    status?.removeEventListener("change", read);
    browser.removeEventListener("focus", read);
    browser.removeEventListener("pageshow", read);
    browser.document.removeEventListener("visibilitychange", read);
  };
}
