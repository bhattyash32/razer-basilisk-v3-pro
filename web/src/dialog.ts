// In-app confirmation dialog (replaces the browser's confirm()). Built on <dialog>, so Esc and focus trapping are native.

export interface AskOptions {
  title: string;
  body?: string;
  /** Optional short list shown under the body (e.g. which buttons will change). */
  items?: string[];
  confirm: string;
  cancel?: string;
  /** Destructive action: red confirm button, and Cancel gets the initial focus. */
  danger?: boolean;
}

/** Resolves true when confirmed; false on Cancel, Esc or a click outside. */
export function ask(o: AskOptions): Promise<boolean> {
  const dlg = document.createElement('dialog');
  dlg.className = 'ask';
  dlg.setAttribute('aria-labelledby', 'ask-title');
  dlg.innerHTML = `
    <form method="dialog" class="ask-box">
      <h3 id="ask-title"></h3>
      <p class="ask-body muted"></p>
      <ul class="ask-items"></ul>
      <div class="ask-actions">
        <button class="ghost" value="cancel"></button>
        <button value="ok"></button>
      </div>
    </form>`;
  dlg.querySelector('h3')!.textContent = o.title;
  const body = dlg.querySelector<HTMLElement>('.ask-body')!;
  if (o.body) body.textContent = o.body; else body.remove();
  const list = dlg.querySelector('ul')!;
  if (o.items?.length) o.items.forEach((t) => { const li = document.createElement('li'); li.textContent = t; list.append(li); });
  else list.remove();
  const [cancelBtn, okBtn] = dlg.querySelectorAll<HTMLButtonElement>('.ask-actions button');
  cancelBtn.textContent = o.cancel ?? 'Cancel';
  okBtn.textContent = o.confirm;
  if (o.danger) okBtn.classList.add('danger');

  // A click on the backdrop (outside the box) cancels.
  dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close('cancel'); });

  document.body.append(dlg);
  dlg.showModal();
  (o.danger ? cancelBtn : okBtn).focus();
  return new Promise((resolve) => {
    dlg.addEventListener('close', () => { resolve(dlg.returnValue === 'ok'); dlg.remove(); }, { once: true });
  });
}
