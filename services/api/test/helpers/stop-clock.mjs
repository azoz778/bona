/**
 * The app's clock stands still until the test `t` ends. For a test that fills a limiter and then expects a refusal: a limiter gives a
 * token back every few seconds, so on a slow machine one came back in between and the refused request went through (CI, 23 Dec 2026).
 */
export function stopClock(t) {
  const at = Date.now();
  t.mock.method(Date, 'now', () => at);
}
