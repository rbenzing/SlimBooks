// Run inside a built image: boot the app, keep one invoice, render it to PDF.
//
//   docker run --rm -v "$PWD/scripts:/smoke:ro" <image> node /smoke/smokeImage.cjs
//
// Under compose the app terminates TLS with a self-signed pair, so there also
// pass -e NODE_TLS_REJECT_UNAUTHORIZED=0 for this script's own requests.
const { spawn } = require('node:child_process');
const { randomBytes } = require('node:crypto');

const secure = process.env.TLS_MODE === 'self';
const base = `${secure ? 'https' : 'http'}://127.0.0.1:3002`;
// As under compose, where the public port is not one the container listens on.
const publicUrl = secure ? 'https://localhost:8080' : base;
const secret = () => randomBytes(32).toString('hex');
const app = spawn('node', ['dist/server/index.js'], {
  cwd: '/app',
  stdio: ['inherit', 'pipe', 'inherit'],
  env: {
    ...process.env,
    CLIENT_URL: publicUrl,
    JWT_SECRET: secret(),
    JWT_REFRESH_SECRET: secret(),
    SESSION_SECRET: secret()
  }
});

// Read from the log, which is where whoever installs it reads it.
let setupCode = '';
app.stdout.on('data', chunk => {
  process.stdout.write(chunk);
  setupCode ||= /Setup code for the first administrator: (\S+)/.exec(chunk)?.[1] ?? '';
});

let token = '';
const call = async (method, path, body) => {
  const response = await fetch(base + path, {
    method,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: body && JSON.stringify(body)
  });
  if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${await response.text()}`);
  return response;
};

const waitForBoot = async () => {
  for (let attempt = 0; attempt < 60; attempt++) {
    try {
      return await call('GET', '/api/health');
    } catch {
      await new Promise(resolve => setTimeout(resolve, 500));
    }
  }
  throw new Error('The app did not start.');
};

const main = async () => {
  const health = await (await waitForBoot()).json();
  if (!JSON.stringify(health).includes('"pdf":true')) throw new Error(`PDF unavailable: ${JSON.stringify(health)}`);

  const admin = { name: 'Smoke', email: 'smoke@example.com', username: 'smoke', password: 'Sm0ke!Test#Passw0rd' };
  if (!setupCode) throw new Error('No setup code was printed.');
  await call('POST', '/api/setup', { ...admin, setupCode });
  const login = await (await call('POST', '/api/auth/login', admin)).json();
  token = login.data.token;

  await call('POST', '/api/clients', { clientData: { name: 'Client', email: 'client@example.com' } });
  await call('POST', '/api/invoices', {
    invoiceData: {
      invoice_number: 'SMOKE-1', client_id: 1, amount: 100, total_amount: 100,
      status: 'sent', issue_date: '2026-01-01', due_date: '2026-02-01'
    }
  });

  const pdf = Buffer.from(await (await call('GET', '/api/pdf/invoice/1/download')).arrayBuffer());
  if (pdf.subarray(0, 4).toString() !== '%PDF') throw new Error('The download is not a PDF.');
  console.log(`Image smoke test passed: ${pdf.length} byte PDF.`);
};

main()
  .then(() => process.exit(0), error => { console.error(error.message); process.exit(1); })
  .finally(() => app.kill());
