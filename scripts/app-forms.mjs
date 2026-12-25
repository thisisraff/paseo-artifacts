// Paseo's sandbox has no allow-forms, so the browser drops a submission before the page hears of
// it. This sends the submit event itself, which is all an App uses. Nothing is ever navigated.
// Bundled into the App runtime.
const submits = (el) => el.type === "submit" || el.type === "image";

function submit(form, submitter = null) {
  if (!form.isConnected) return;
  if (!form.noValidate && !submitter?.formNoValidate && !form.reportValidity()) return;
  form.dispatchEvent(new SubmitEvent("submit", { bubbles: true, cancelable: true, submitter }));
}

export function sendForms() {
  // Listen first, but act once the App's own handlers had their say.
  addEventListener("click", (event) => {
    const button = event.target.closest?.("button, input");
    const { form } = button ?? {};
    if (form && submits(button) && !button.disabled) setTimeout(() => event.defaultPrevented || submit(form, button));
  }, true);
  // Enter clicks the form's submit button. Without one, it submits a form with a single text field.
  addEventListener("keydown", (event) => {
    const { target, key, isComposing } = event;
    if (key !== "Enter" || isComposing || !(target instanceof HTMLInputElement) || !target.form) return;
    const fields = [...target.form.elements];
    if (fields.some(submits) || fields.filter((el) => el instanceof HTMLInputElement && !/^(checkbox|radio|range|color|file|button|reset|hidden)$/.test(el.type)).length !== 1) return;
    setTimeout(() => event.defaultPrevented || submit(target.form));
  }, true);
  HTMLFormElement.prototype.requestSubmit = function (submitter) {
    submit(this, submitter);
  };
}
