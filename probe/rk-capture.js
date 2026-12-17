// RK web driver packet logger. Paste into Chrome DevTools Console on the official RK web driver page
// BEFORE clicking "connect". It only wraps WebHID calls to log them; it sends nothing on its own.
// When done: copy(__rkLog.map(l => l.join(' ')).join('\n'))  -> paste the result back to Claude.
(() => {
  const hex = (v) => Array.from(v instanceof DataView ? new Uint8Array(v.buffer, v.byteOffset, v.byteLength)
                                                      : new Uint8Array(v.buffer ?? v)).map(b => b.toString(16).padStart(2, '0')).join(' ');
  const trim = (s) => s.replace(/( 00)+$/, ' …00');
  window.__rkLog = [];
  const log = (...a) => { const row = [new Date().toISOString().slice(11, 23), ...a]; __rkLog.push(row); console.log('%c[RK]', 'color:#0a0', ...row); };
  const P = HIDDevice.prototype;
  for (const name of ['sendFeatureReport', 'sendReport', 'receiveFeatureReport']) {
    const orig = P[name];
    P[name] = async function (id, data) {
      if (name !== 'receiveFeatureReport') log(name, 'id=' + id, 'len=' + data.byteLength, trim(hex(data)));
      const r = await orig.apply(this, arguments);
      if (name === 'receiveFeatureReport') log(name, 'id=' + id, 'len=' + r.byteLength, trim(hex(r)));
      return r;
    };
  }
  const origOpen = P.open;
  P.open = function () {
    log('open', this.productName, 'pid=0x' + this.productId.toString(16),
        JSON.stringify(this.collections.map(c => [c.usagePage.toString(16), c.usage])));
    this.addEventListener('inputreport', (e) => log('input', 'id=' + e.reportId, trim(hex(e.data))));
    return origOpen.apply(this, arguments);
  };
  console.log('[RK] logger installed');
})();
