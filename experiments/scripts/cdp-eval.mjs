// Minimal CDP evaluate helper: node cdp-eval.mjs <wsUrl> <expression> [awaitPromise]
const [wsUrl, expr, awaitFlag] = process.argv.slice(2);
const ws = new WebSocket(wsUrl);
let id = 1;
const pending = new Map();
ws.onopen = () => {
  ws.send(JSON.stringify({ id: id++, method: 'Runtime.enable' }));
  ws.send(JSON.stringify({
    id: 99,
    method: 'Runtime.evaluate',
    params: { expression: expr, awaitPromise: awaitFlag === 'await', returnByValue: true },
  }));
};
ws.onmessage = (ev) => {
  const msg = JSON.parse(ev.data);
  if (msg.id === 99) {
    const r = msg.result;
    if (r && r.exceptionDetails) {
      console.log('EXCEPTION:', JSON.stringify(r.exceptionDetails.exception || r.exceptionDetails).slice(0, 800));
    } else {
      console.log('RESULT:', JSON.stringify(r && r.result ? r.result.value : r).slice(0, 2000));
    }
    ws.close();
    process.exit(0);
  }
  if (msg.method === 'Runtime.consoleAPICalled') {
    console.log('CONSOLE:', msg.params.type, msg.params.args.map((a) => a.value || a.description).join(' '));
  }
  if (msg.method === 'Runtime.exceptionThrown') {
    console.log('EXC:', JSON.stringify(msg.params.exceptionDetails).slice(0, 500));
  }
};
ws.onerror = (e) => { console.log('WS ERROR', e.message || e); process.exit(1); };
setTimeout(() => { console.log('timeout'); process.exit(1); }, 8000);
