/* Example plugin entry point.
 *
 * A marketplace plugin is an ES module that exports `activate(context)`.
 * `context.vehicle` only carries the reads the user consented to — this
 * template asks for none, so it can only use `context.ui` and `context.storage`.
 * Vehicle writes are never granted by the app.
 */
export function activate(context) {
  context.ui.notify("Example plugin ready");
}

export function deactivate() {
  /* Release anything you opened here. */
}
