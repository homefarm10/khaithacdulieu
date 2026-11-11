const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { createApp, PythonBridge } = require('../server');

async function start(t, options) {
  const { app, bridge } = createApp(options);
  const server = await new Promise((resolve) => {
    const instance = app.listen(0, '127.0.0.1', () => resolve(instance));
  });
  t.after(async () => { bridge.close(); await new Promise((resolve) => server.close(resolve)); });
  const url = `http://127.0.0.1:${server.address().port}`;
  async function request(route, method = 'GET', body) {
    const options = { method };
    if (body !== undefined) {
      options.headers = { 'Content-Type': 'application/json' };
      options.body = JSON.stringify(body);
    }
    const response = await fetch(url + route, options);
    return { status: response.status, body: await response.json() };
  }
  return { request, url, bridge };
}

test('static interface and API validation', async (t) => {
  const { request, url } = await start(t);
  const page = await fetch(url);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /Phân cụm khách hàng/);
  assert.equal((await fetch(url + '/data.csv')).status, 404);
  for (const query of ['page=0', 'page=-1', 'page=1.2', 'page=abc', 'page=1&page=2', 'table=other']) {
    assert.equal((await request('/api/table?' + query)).status, 400);
  }
  assert.equal((await request('/api/unknown')).status, 404);
  for (const body of [null, [], 5, '5', { clusterCount: null }, { clusterCount: '' }, { clusterCount: '5' }, { clusterCount: true }, { clusterCount: {} }, { clusterCount: [] }, { clusterCount: -1 }, { clusterCount: 0 }, { clusterCount: 1 }, { clusterCount: 2.5 }, { clusterCount: Number.MAX_SAFE_INTEGER + 1 }]) {
    const result = await request('/api/cluster', 'POST', body);
    assert.equal(result.status, 400, JSON.stringify(body));
    assert.match(result.body.error, /JSON|Số cụm/);
  }
  const malformed = await fetch(url + '/api/cluster', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{' });
  assert.equal(malformed.status, 400);
  assert.match((await malformed.json()).error, /JSON không hợp lệ/);
});

test('wrong sequence, missing file, retry, concurrent request and worker recovery', async (t) => {
  const { request, bridge } = await start(t, { dataPath: path.join(__dirname, 'missing.csv') });
  assert.equal((await request('/api/cluster', 'POST')).status, 409);
  assert.equal((await request('/api/cluster/auto', 'POST')).status, 409);
  assert.equal((await request('/api/table?table=auto_clustered')).status, 409);
  assert.equal((await request('/api/table')).status, 500);
  assert.equal((await request('/api/table')).status, 500);
  // Occupied bridge must reject another task immediately, without queuing it.
  const first = bridge.request({ action: 'table' });
  await assert.rejects(bridge.request({ action: 'process' }), { status: 409 });
  await assert.rejects(first, /Không tìm thấy/);
  const interrupted = bridge.request({ action: 'table' });
  bridge.child.kill();
  await assert.rejects(interrupted, /đã dừng|Mất kết nối/);
  assert.equal((await request('/api/cluster', 'POST')).status, 409);
});

test('automatic clustering API preserves customer data and both cached results', async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'customer-lab-auto-'));
  const dataPath = path.join(directory, 'data.csv');
  t.after(() => { fs.unlinkSync(dataPath); fs.rmdirSync(directory); });
  const lines = ['Invoice,StockCode,Description,Quantity,InvoiceDate,Price,Customer ID,Country'];
  for (let i = 0; i < 60; i++) {
    lines.push(`I${i},001A,Product,${1 + i % 9},2011-${String(1 + i % 12).padStart(2, '0')}-01 10:00,${1.25 + i},${12000 + i},UK`);
  }
  fs.writeFileSync(dataPath, lines.join('\n'));
  const { request } = await start(t, { dataPath });
  assert.equal((await request('/api/process', 'POST')).status, 200);
  const processed = await request('/api/table?table=processed');
  const automatic = await request('/api/cluster/auto', 'POST');
  assert.equal(automatic.status, 200);
  assert.ok(automatic.body.autoClusterCount > 2 && automatic.body.autoClusterCount < 15);
  assert.equal(automatic.body.clusterCount, null);
  assert.deepEqual(automatic.body.elbow.kValues, Array.from({ length: 14 }, (_, i) => i + 2));
  assert.equal(automatic.body.elbow.warning, null);
  assert.ok(automatic.body.elbow.objectives.every(Number.isFinite));
  const first = await request('/api/table?table=auto_clustered');
  assert.equal(first.status, 200);
  assert.deepEqual(first.body.columns, [...processed.body.columns, 'FCM_Label']);
  assert.deepEqual(first.body.rows.map((row) => row.slice(0, -1)), processed.body.rows);
  const second = await request('/api/table?table=auto_clustered&page=2');
  assert.equal(second.status, 200);
  assert.equal(first.body.rows.length + second.body.rows.length, 60);
  for (const row of [...first.body.rows, ...second.body.rows]) {
    assert.ok(Number.isInteger(row.at(-1)) && row.at(-1) >= 0 && row.at(-1) < automatic.body.autoClusterCount);
  }
  const defaultResult = await request('/api/cluster', 'POST');
  assert.equal(defaultResult.status, 200);
  assert.equal(defaultResult.body.clusterCount, 11);
  assert.equal((await request('/api/cluster', 'POST', {})).body.clusterCount, 11);
  const fixed = await request('/api/table?table=clustered');
  assert.equal(fixed.status, 200);
  for (const count of [5, 3, 11]) {
    const custom = await request('/api/cluster', 'POST', { clusterCount: count });
    assert.equal(custom.status, 200);
    assert.equal(custom.body.clusterCount, count);
    const table = await request('/api/table?table=clustered');
    const lastPage = await request('/api/table?table=clustered&page=2');
    assert.equal(table.body.clusterCount, count);
    assert.equal(lastPage.body.clusterCount, count);
    assert.equal(table.body.total, processed.body.total);
    assert.deepEqual(table.body.rows.map((row) => row.slice(0, -1)), processed.body.rows);
    assert.ok([...table.body.rows, ...lastPage.body.rows].every((row) => Number.isInteger(row.at(-1)) && row.at(-1) >= 0 && row.at(-1) < count));
    assert.deepEqual((await request('/api/cluster', 'POST', { clusterCount: count })).body, custom.body);
    assert.deepEqual((await request('/api/table?table=clustered')).body.rows, table.body.rows);
  }
  for (const [count, status] of [[null, 400], [1.5, 400], [61, 422]]) {
    assert.equal((await request('/api/cluster', 'POST', { clusterCount: count })).status, status);
    assert.deepEqual((await request('/api/table?table=clustered')).body, fixed.body);
  }
  const again = await request('/api/cluster/auto', 'POST');
  assert.equal(again.status, 200);
  assert.deepEqual(again.body.elbow, automatic.body.elbow);
  assert.deepEqual((await request('/api/table?table=auto_clustered')).body.rows, first.body.rows);
  assert.deepEqual((await request('/api/table?table=clustered')).body.rows, fixed.body.rows);
  assert.deepEqual((await request('/api/table?table=processed')).body.rows, processed.body.rows);
});

test('insufficient Elbow candidates return HTTP 422 with a reason and no partial result', async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'customer-lab-small-'));
  const dataPath = path.join(directory, 'data.csv');
  t.after(() => { fs.unlinkSync(dataPath); fs.rmdirSync(directory); });
  fs.writeFileSync(dataPath, [
    'Invoice,StockCode,Description,Quantity,InvoiceDate,Price,Customer ID,Country',
    'I1,001A,Product,1,2011-01-01 10:00,1,12001,UK',
    'I2,001A,Product,2,2011-02-01 10:00,2,12002,UK',
    'I3,001A,Product,3,2011-03-01 10:00,3,12003,UK',
  ].join('\n'));
  const { request } = await start(t, { dataPath });
  assert.equal((await request('/api/process', 'POST')).status, 200);
  const result = await request('/api/cluster/auto', 'POST');
  assert.equal(result.status, 422);
  assert.match(result.body.error, /3 valid k values/);
  assert.equal((await request('/api/table?table=auto_clustered')).status, 409);
  const processed = await request('/api/table?table=processed');
  assert.equal(processed.status, 200);
  assert.equal(processed.body.total, 3);
  assert.equal(processed.body.autoClusterCount, null);
  assert.equal(processed.body.elbow, null);
  const fixed = await request('/api/cluster', 'POST');
  assert.equal(fixed.status, 422);
  assert.match(fixed.body.error, /11 cụm.*tối đa 3/);
  assert.equal((await request('/api/table?table=clustered')).status, 409);
});

test('missing Python executable returns actionable error', async (t) => {
  const { request } = await start(t, { python: 'python-executable-does-not-exist' });
  const result = await request('/api/table');
  assert.equal(result.status, 500);
  assert.match(result.body.error, /Không khởi động được Python/);
});

test('SSFCM validates input, covers every label, paginates and preserves other results', async (t) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'customer-lab-ss-'));
  const dataPath = path.join(directory, 'data.csv');
  t.after(() => { fs.unlinkSync(dataPath); fs.rmdirSync(directory); });
  const lines = ['Invoice,StockCode,Description,Quantity,InvoiceDate,Price,Customer ID,Country'];
  for (let i = 0; i < 60; i++) lines.push(`I${i},001A,Product,${1 + i % 9},2011-${String(1 + i % 12).padStart(2, '0')}-01 10:00,${1.25 + i},${12000 + i},UK`);
  fs.writeFileSync(dataPath, lines.join('\n'));
  const { request, url } = await start(t, { dataPath });
  const payload = { clusterCount: 2, clusterNames: [' Tiềm năng ', 'Trung thành'], labels: [{ customerId: 12000, label: 0 }, { customerId: 12051, label: 1 }] };
  assert.equal((await request('/api/cluster/ss', 'POST', payload)).status, 409);
  assert.equal((await request('/api/table?table=ss_clustered')).status, 409);
  for (const body of [null, [], 1, {}, { ...payload, clusterCount: 1 }, { ...payload, clusterCount: true }, { ...payload, clusterNames: ['A', ' '] }, { ...payload, clusterNames: ['A'] }, { ...payload, labels: {} }, { ...payload, labels: [null] }, { ...payload, labels: [{ customerId: '12000', label: 0 }] }, { ...payload, labels: [{ customerId: 12000, label: true }] }, { ...payload, labels: [{ customerId: 12000, label: 2 }] }]) {
    assert.equal((await request('/api/cluster/ss', 'POST', body)).status, 400, JSON.stringify(body));
  }
  assert.equal((await request('/api/cluster/ss', 'POST')).status, 400);
  const malformed = await fetch(url + '/api/cluster/ss', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{' });
  assert.equal(malformed.status, 400);
  assert.equal((await request('/api/process', 'POST')).body.rfmClusterLimit, 60);
  const processed = (await request('/api/table?table=processed')).body;
  await request('/api/cluster', 'POST');
  await request('/api/cluster/auto', 'POST');
  const fixed = (await request('/api/table?table=clustered')).body;
  const automatic = (await request('/api/table?table=auto_clustered')).body;
  const missing = await request('/api/cluster/ss', 'POST', { ...payload, labels: payload.labels.slice(0, 1) });
  assert.equal(missing.status, 422);
  assert.match(missing.body.error, /Cần gán đầy đủ loại nhãn.*Trung thành/);
  assert.equal((await request('/api/table?table=ss_clustered')).status, 409);
  const result = await request('/api/cluster/ss', 'POST', payload);
  assert.equal(result.status, 200);
  assert.equal(result.body.ssClusterCount, 2);
  assert.deepEqual(result.body.ssClusterNames, ['Tiềm năng', 'Trung thành']);
  const first = (await request('/api/table?table=ss_clustered')).body;
  const second = (await request('/api/table?table=ss_clustered&page=2')).body;
  assert.deepEqual(first.columns, [...processed.columns.filter((column) => column !== 'Segment'), 'SSFCM_Label']);
  assert.deepEqual(first.rows.map((row) => row.slice(0, -1)), processed.rows.map((row) => row.slice(0, -1)));
  assert.equal(first.rows.length + second.rows.length, 60);
  assert.equal(first.rows[0].at(-1), 0);
  assert.equal(second.rows[1].at(-1), 1);
  assert.ok([...first.rows, ...second.rows].every((row) => Number.isInteger(row.at(-1)) && row.at(-1) >= 0 && row.at(-1) < 2));
  const invalid = [
    [{ ...payload, clusterNames: ['A', ' a '] }, 400],
    [{ ...payload, labels: [...payload.labels, payload.labels[0]] }, 400],
    [{ ...payload, labels: [{ customerId: 99999, label: 0 }] }, 400],
    [{ ...payload, labels: [] }, 422],
    [{ ...payload, clusterCount: 61, clusterNames: Array.from({ length: 61 }, (_, i) => `Cụm ${i}`) }, 422],
  ];
  for (const [body, status] of invalid) {
    assert.equal((await request('/api/cluster/ss', 'POST', body)).status, status);
    assert.deepEqual((await request('/api/table?table=ss_clustered')).body, first);
  }
  assert.equal((await request('/api/cluster/ss', 'POST', { ...payload, padding: 'x'.repeat(120000) })).status, 200);
  assert.equal((await request('/api/cluster/ss', 'POST', { ...payload, padding: 'x'.repeat(2 * 1024 * 1024) })).status, 413);
  const allLabels = Array.from({ length: 60 }, (_, i) => ({ customerId: 12000 + i, label: i % 2 }));
  assert.equal((await request('/api/cluster/ss', 'POST', { ...payload, labels: allLabels })).status, 200);
  const all = (await request('/api/table?table=ss_clustered')).body;
  assert.deepEqual(all.rows.map((row) => row.at(-1)), allLabels.slice(0, 50).map((item) => item.label));
  const finalProcessed = (await request('/api/table?table=processed')).body;
  assert.deepEqual(finalProcessed.columns, processed.columns);
  assert.deepEqual(finalProcessed.rows, processed.rows);
  for (const [table, original] of [['clustered', fixed], ['auto_clustered', automatic]]) {
    const actual = (await request('/api/table?table=' + table)).body;
    assert.deepEqual(actual.rows, original.rows);
    assert.equal(actual.clusterCount, original.clusterCount);
    assert.deepEqual(actual.elbow, original.elbow);
  }
});

test('worker timeout ends the session and clears the request lock', async (t) => {
  const bridge = new PythonBridge({ timeout: 1 });
  t.after(() => bridge.close());
  await assert.rejects(bridge.request({ action: 'table' }), { status: 504 });
  assert.equal(bridge.child, null);
  assert.equal(bridge.pending, null);
});
