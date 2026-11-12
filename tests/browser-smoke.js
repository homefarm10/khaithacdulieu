// Optional UI check using an existing Chrome/Edge installation (no browser download).
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { createApp } = require('../server');

async function connect(url) {
  const socket = new WebSocket(url);
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => { socket.close(); reject(new Error('Browser WebSocket connection timed out.')); }, 10000);
    socket.addEventListener('open', () => { clearTimeout(timer); resolve(); }, { once: true });
    socket.addEventListener('error', (error) => { clearTimeout(timer); reject(error); }, { once: true });
  });
  let sequence = 0;
  const pending = new Map();
  const errors = [];
  socket.addEventListener('message', ({ data }) => {
    const message = JSON.parse(data);
    if (message.method === 'Runtime.exceptionThrown') errors.push(message.params.exceptionDetails);
    const handler = pending.get(message.id);
    if (!handler) return;
    clearTimeout(handler.timer);
    pending.delete(message.id);
    if (message.error) handler.reject(new Error(JSON.stringify(message.error)));
    else handler.resolve(message.result);
  });
  return {
    errors,
    close: () => socket.close(),
    send(method, params = {}) {
      return new Promise((resolve, reject) => {
        const id = ++sequence;
        const timer = setTimeout(() => { pending.delete(id); reject(new Error(`CDP timeout: ${method}`)); }, 20000);
        pending.set(id, { resolve, reject, timer });
        socket.send(JSON.stringify({ id, method, params }));
      });
    },
  };
}

(async () => {
  const executable = [process.env.BROWSER_PATH, 'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'].find((candidate) => candidate && fs.existsSync(candidate));
  assert.ok(executable, 'Cần Chrome/Edge hoặc BROWSER_PATH để chạy kiểm tra giao diện.');
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'customer-lab-browser-'));
  const { app, bridge } = createApp();
  const server = await new Promise((resolve) => {
    const instance = app.listen(0, '127.0.0.1', () => resolve(instance));
  });
  let browser;
  let cdp;
  let browserConnection;
  try {
    browser = spawn(executable, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank'], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
    const endpoint = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Browser startup timed out.')), 20000);
      let stderr = '';
      browser.on('error', (error) => { clearTimeout(timer); reject(error); });
      browser.on('exit', (code) => { clearTimeout(timer); reject(new Error(`Browser exited: ${code}. ${stderr.slice(-1000)}`)); });
      browser.stderr.on('data', (chunk) => {
        stderr += chunk;
        const match = stderr.match(/DevTools listening on (ws:\/\/\S+)/);
        if (match) { clearTimeout(timer); resolve(match[1]); }
      });
    });
    browserConnection = await connect(endpoint);
    const host = new URL(endpoint).host;
    const target = await (await fetch(`http://${host}/json/new?about:blank`, { method: 'PUT' })).json();
    cdp = await connect(target.webSocketDebuggerUrl);
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1050, deviceScaleFactor: 1, mobile: false });
    async function evaluate(expression) {
      const result = await cdp.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
      if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails));
      return result.result.value;
    }
    async function waitFor(expression) {
      for (let i = 0; i < 150; i++) {
        if (await evaluate(expression)) return;
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
      const state = await evaluate("({ status: document.getElementById('status-text')?.textContent, error: document.getElementById('error-text')?.textContent, ssError: document.getElementById('ss-error')?.textContent, note: document.getElementById('note-text')?.textContent, requests: window.fcmRequests, ssRequests: window.ssRequests })");
      throw new Error(`UI wait timed out: ${expression}. ${JSON.stringify(state)}`);
    }
    const idle = "document.getElementById('status').hidden && document.getElementById('error').hidden";
    async function checkVisibleTable(table) {
      const actual = await evaluate(`(async () => {
        const page = document.getElementById('page-input').value;
        const data = await (await fetch('/api/table?table=${table}&page=' + page)).json();
        const indices = data.columns.map((_, index) => index).filter(index => data.columns[index] !== 'Segment');
        const expectedColumns = indices.map(index => data.columns[index]);
        const hasDropdown = !!document.querySelector('.ss-label-select');
        return {
          expectedColumns: ['STT', ...expectedColumns, ...(hasDropdown ? ['Chọn nhãn bán giám sát'] : [])],
          actualColumns: [...document.querySelectorAll('#table-head th')].map(cell => cell.textContent),
          expectedRows: data.rows.map(row => indices.map(index => row[index] == null ? '' : String(row[index]))),
          actualRows: [...document.querySelectorAll('#table-body tr')].map(row => [...row.cells].slice(1, hasDropdown ? -1 : undefined).map(cell => cell.textContent)),
          columnCount: expectedColumns.length + Number(hasDropdown),
          reportedCount: document.getElementById('row-count').textContent,
          description: document.getElementById('table-description').textContent,
          note: document.getElementById('note-text').textContent,
        };
      })()`);
      assert.deepEqual(actual.actualColumns, actual.expectedColumns, `${table}: tiêu đề phải đúng thứ tự và không có Segment.`);
      assert.deepEqual(actual.actualRows, actual.expectedRows, `${table}: giá trị phải nằm đúng cột sau khi ẩn Segment.`);
      assert.ok(actual.reportedCount.endsWith(`· ${actual.columnCount} cột`), `${table}: thống kê số cột hiển thị phải đúng.`);
      assert.doesNotMatch(actual.description + actual.note, /Segment/);
    }
    await cdp.send('Page.navigate', { url: `http://127.0.0.1:${server.address().port}` });
    await waitFor(`document.querySelectorAll('#table-body tr').length === 50 && ${idle}`);
    assert.equal(await evaluate("document.querySelectorAll('#table-head th').length"), 9);
    assert.equal(await evaluate("document.getElementById('auto-cluster-button').hidden"), true);
    assert.equal(await evaluate("document.getElementById('ss-cluster-button').hidden"), true);
    await evaluate("document.getElementById('next').click()");
    await waitFor(`document.getElementById('page-input').value === '2' && ${idle}`);
    assert.equal(await evaluate("document.querySelector('#table-body td').textContent"), '51');
    await evaluate("document.getElementById('process-button').click()");
    await waitFor(`document.querySelector('.tab.active').dataset.table === 'processed' && ${idle}`);
    assert.equal(await evaluate("document.querySelectorAll('#table-head th').length"), 9);
    await checkVisibleTable('processed');
    assert.equal(await evaluate("document.getElementById('auto-cluster-button').hidden"), false);
    assert.equal(await evaluate("document.getElementById('auto-cluster-button').disabled"), false);
    assert.equal(await evaluate("document.getElementById('ss-cluster-button').hidden"), false);
    assert.equal(await evaluate("document.getElementById('cluster-button').nextElementSibling.id"), 'ss-cluster-button');
    await evaluate(`window.fcmRequests = []; window.ssRequests = []; const originalFetch = window.fetch; window.fetch = (...args) => { if (args[0] === '/api/cluster') window.fcmRequests.push(JSON.parse(args[1].body)); if (args[0] === '/api/cluster/ss') window.ssRequests.push(JSON.parse(args[1].body)); return originalFetch(...args); };`);
    assert.equal(await evaluate("document.getElementById('cluster-options').hidden"), true);
    await evaluate("document.getElementById('cluster-button').click()");
    assert.equal(await evaluate("document.getElementById('cluster-options').hidden"), false);
    assert.equal(await evaluate("document.getElementById('custom-cluster-button') === null"), true);
    assert.equal(await evaluate("document.getElementById('custom-cluster-form').hidden"), false);
    assert.equal(await evaluate("document.getElementById('cluster-count').value"), '');
    assert.ok(await evaluate("(() => { const fixed = document.getElementById('default-cluster-button').getBoundingClientRect(); const form = document.getElementById('custom-cluster-form').getBoundingClientRect(); const input = document.getElementById('cluster-count').getBoundingClientRect(); const submit = document.querySelector('#custom-cluster-form button').getBoundingClientRect(); const hint = document.getElementById('cluster-count-hint').getBoundingClientRect(); return fixed.right < form.left && input.right < submit.left && Math.abs(input.top - submit.top) < 3 && hint.top >= input.bottom; })()"), 'Desktop: nút mặc định bên trái, ô nhập và nút chạy cùng hàng bên phải, hướng dẫn dưới ô nhập.');
    assert.equal(await evaluate("document.getElementById('cluster-button').getAttribute('aria-expanded')"), 'true');
    assert.equal(await evaluate("document.querySelector('.tab.active').dataset.table"), 'processed');
    assert.equal(await evaluate('window.fcmRequests.length'), 0);
    await evaluate("document.getElementById('cluster-button').click()");
    assert.equal(await evaluate("document.getElementById('cluster-options').hidden"), true);
    await evaluate("document.getElementById('cluster-button').click(); document.getElementById('default-cluster-button').click()");
    assert.equal(await evaluate("document.getElementById('cluster-options-fields').disabled && document.getElementById('default-cluster-button').matches(':disabled')"), true);
    await waitFor(`document.querySelector('.tab.active').dataset.table === 'clustered' && ${idle}`);
    assert.equal(await evaluate("document.querySelectorAll('#table-head th').length"), 10);
    await checkVisibleTable('clustered');
    assert.equal(await evaluate("document.querySelector('#table-head th:last-child').textContent"), 'FCM_Label');
    assert.equal(await evaluate("document.querySelectorAll('.label-cell').length"), 50);
    assert.match(await evaluate("document.getElementById('note-text').textContent"), /m = 1\.5\./);
    assert.match(await evaluate("document.getElementById('note-text').textContent"), /Số cụm: 11;/);
    assert.equal(await evaluate("document.getElementById('custom-cluster-form').hidden"), false);
    assert.equal(await evaluate("document.getElementById('cluster-count').value"), '');
    const originalRows = await evaluate("document.getElementById('table-body').textContent");
    for (const value of ['', '2.5', '-1', '0', '1']) {
      await evaluate(`document.getElementById('cluster-count').value = ${JSON.stringify(value)}; document.getElementById('custom-cluster-form').requestSubmit()`);
      assert.equal(await evaluate("document.getElementById('cluster-count-error').hidden"), false);
      assert.equal(await evaluate("document.getElementById('cluster-count').getAttribute('aria-invalid')"), 'true');
      assert.match(await evaluate("document.getElementById('cluster-count-error').textContent"), /số nguyên từ 2/);
      assert.equal(await evaluate('window.fcmRequests.length'), 1);
      assert.equal(await evaluate("document.getElementById('table-body').textContent"), originalRows);
    }
    // Submit the custom count with the keyboard, then change it and return to default.
    await evaluate("document.getElementById('cluster-count').value = '5'; document.getElementById('cluster-count').dispatchEvent(new Event('input')); document.getElementById('cluster-count').focus()");
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r', unmodifiedText: '\r' });
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
    await waitFor(`/Số cụm: 5;/.test(document.getElementById('note-text').textContent) && ${idle}`);
    await evaluate("document.getElementById('next').click()");
    await waitFor(`document.getElementById('page-input').value === '2' && ${idle}`);
    assert.match(await evaluate("document.getElementById('note-text').textContent"), /Số cụm: 5;/);
    await checkVisibleTable('clustered');
    assert.equal(await evaluate("document.querySelector('#table-body td').textContent"), '51');
    await evaluate("document.getElementById('cluster-count').value = '3'; document.getElementById('custom-cluster-form').requestSubmit()");
    await waitFor(`/Số cụm: 3;/.test(document.getElementById('note-text').textContent) && document.getElementById('page-input').value === '1' && ${idle}`);
    await evaluate("document.getElementById('default-cluster-button').click()");
    await waitFor(`/Số cụm: 11;/.test(document.getElementById('note-text').textContent) && ${idle}`);
    assert.deepEqual(await evaluate('window.fcmRequests'), [{ clusterCount: 11 }, { clusterCount: 5 }, { clusterCount: 3 }, { clusterCount: 11 }]);
    const successfulRows = await evaluate("document.getElementById('table-body').textContent");
    await evaluate("document.getElementById('cluster-count').value = '9007199254740991'; document.getElementById('custom-cluster-form').requestSubmit()");
    await waitFor("document.getElementById('status').hidden && !document.getElementById('error').hidden");
    assert.match(await evaluate("document.getElementById('error-text').textContent"), /tối đa/);
    assert.equal(await evaluate("document.getElementById('table-body').textContent"), successfulRows);
    assert.match(await evaluate("document.getElementById('note-text').textContent"), /Số cụm: 11;/);
    await evaluate("document.getElementById('cluster-count').value = '5'; document.getElementById('custom-cluster-form').requestSubmit()");
    await waitFor(`/Số cụm: 5;/.test(document.getElementById('note-text').textContent) && ${idle}`);
    await evaluate("document.getElementById('auto-cluster-button').click()");
    assert.equal(await evaluate("document.getElementById('cluster-options').hidden"), true);
    assert.equal(await evaluate("document.getElementById('cluster-button').getAttribute('aria-expanded')"), 'false');
    assert.equal(await evaluate("document.getElementById('auto-cluster-button').disabled && document.getElementById('cluster-button').disabled && document.getElementById('process-button').disabled"), true);
    assert.equal(await evaluate("document.getElementById('cluster-count').matches(':disabled') && document.querySelector('#custom-cluster-form button').matches(':disabled')"), true);
    await waitFor(`document.querySelector('.tab.active').dataset.table === 'auto_clustered' && ${idle}`);
    assert.equal(await evaluate("document.querySelectorAll('#table-head th').length"), 10);
    await checkVisibleTable('auto_clustered');
    assert.equal(await evaluate("document.getElementById('cluster-options').hidden"), true);
    assert.equal(await evaluate("document.querySelector('#table-head th:last-child').textContent"), 'FCM_Label');
    assert.equal(await evaluate("document.querySelectorAll('.label-cell').length"), 50);
    assert.match(await evaluate("document.getElementById('note-text').textContent"), /Số cụm Elbow đã chọn: \d+/);
    assert.match(await evaluate("document.getElementById('note-text').textContent"), /m = 2\./);
    assert.equal(await evaluate("document.querySelector('.step.current').dataset.step"), 'clustered');
    await evaluate("document.getElementById('next').click()");
    await waitFor(`document.getElementById('page-input').value === '2' && ${idle}`);
    assert.equal(await evaluate("document.querySelector('#table-body td').textContent"), '51');
    for (const table of ['raw', 'processed', 'clustered', 'auto_clustered']) {
      await evaluate(`document.querySelector('[data-table="${table}"]').click()`);
      await waitFor(`document.querySelector('.tab.active').dataset.table === '${table}' && ${idle}`);
      await checkVisibleTable(table);
    }
    const output = path.join(__dirname, '..', '.preview');
    fs.mkdirSync(output, { recursive: true });
    async function screenshot(name) {
      const result = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
      fs.writeFileSync(path.join(output, name), Buffer.from(result.data, 'base64'));
    }
    await evaluate("document.getElementById('cluster-button').click()");
    assert.equal(await evaluate("document.getElementById('cluster-options').hidden"), false);
    await screenshot('desktop.png');
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
    assert.equal(await evaluate("document.getElementById('cluster-options').hidden"), false);
    assert.equal(await evaluate("document.getElementById('custom-cluster-form').hidden"), false);
    assert.ok(await evaluate("(() => { const fixed = document.getElementById('default-cluster-button').getBoundingClientRect(); const input = document.getElementById('cluster-count').getBoundingClientRect(); const hint = document.getElementById('cluster-count-hint').getBoundingClientRect(); const submit = document.querySelector('#custom-cluster-form button').getBoundingClientRect(); return fixed.bottom < input.top && input.bottom <= hint.top && hint.bottom < submit.top; })()"), 'Mobile: nút mặc định, ô nhập, hướng dẫn và nút chạy phải xếp dọc.');
    assert.ok(await evaluate('document.documentElement.scrollWidth <= window.innerWidth'), 'Trang mobile không được tràn ngang.');
    assert.ok(await evaluate("[...document.querySelectorAll('.tab, .actions button, .cluster-options button, #cluster-count')].every(element => { const rect = element.getBoundingClientRect(); return rect.left >= 0 && rect.right <= window.innerWidth; })"), 'Các nút, ô nhập và tab phải nằm trong chiều rộng mobile.');
    await evaluate("document.getElementById('cluster-count').value = '3'; document.getElementById('custom-cluster-form').requestSubmit()");
    await waitFor(`document.querySelector('.tab.active').dataset.table === 'clustered' && /Số cụm: 3;/.test(document.getElementById('note-text').textContent) && ${idle}`);
    assert.ok(await evaluate('document.documentElement.scrollWidth <= window.innerWidth'), 'Kết quả tùy chỉnh mobile không được tràn ngang.');
    await screenshot('mobile.png');
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1050, deviceScaleFactor: 1, mobile: false });
    await evaluate("document.getElementById('ss-cluster-button').click()");
    assert.equal(await evaluate("document.getElementById('ss-options').hidden"), false);
    assert.equal(await evaluate("document.getElementById('cluster-options').hidden"), true);
    for (const count of ['', '1', '2.5', '9007199254740991']) {
      await evaluate(`document.getElementById('ss-cluster-count').value = ${JSON.stringify(count)}; document.getElementById('ss-count-form').requestSubmit()`);
      assert.equal(await evaluate("document.getElementById('ss-error').hidden"), false);
      assert.equal(await evaluate("document.getElementById('ss-names-form').hidden"), true);
    }
    await evaluate("document.getElementById('ss-cluster-count').value = '3'; document.getElementById('ss-count-form').requestSubmit()");
    assert.equal(await evaluate("document.querySelectorAll('#ss-name-inputs input').length"), 3);
    await evaluate("document.getElementById('ss-names-form').requestSubmit()");
    assert.match(await evaluate("document.getElementById('ss-error').textContent"), /nhập đủ tên/);
    await evaluate("document.getElementById('ss-name-0').value = 'A'; document.getElementById('ss-name-1').value = ' a '; document.getElementById('ss-name-2').value = 'C'; document.getElementById('ss-names-form').requestSubmit()");
    assert.match(await evaluate("document.getElementById('ss-error').textContent"), /trùng nhau/);
    await evaluate("document.getElementById('ss-name-0').value = ' Tiềm năng '; document.getElementById('ss-name-1').value = 'Trung thành'; document.getElementById('ss-name-2').value = 'Khách mới'; document.getElementById('ss-names-form').requestSubmit()");
    await waitFor(`document.querySelectorAll('.ss-label-select').length === 50 && ${idle}`);
    await checkVisibleTable('processed');
    assert.equal(await evaluate("document.getElementById('ss-names-form').hidden && document.getElementById('ss-count-form').hidden"), true);
    assert.equal(await evaluate("document.querySelectorAll('[data-table]').length"), 4);
    assert.equal(await evaluate("document.getElementById('ss-options').textContent.includes('Thiết lập lại')"), false);
    assert.equal(await evaluate("[...document.querySelectorAll('#table-head th')].some(cell => cell.textContent === 'Segment')"), false);
    assert.equal(await evaluate("document.querySelector('#table-head th:last-child').textContent"), 'Chọn nhãn bán giám sát');
    assert.deepEqual(await evaluate("[...document.querySelector('.ss-label-select').options].map(option => option.textContent)"), ['Chưa gán nhãn', 'Tiềm năng', 'Trung thành', 'Khách mới']);
    await evaluate("document.getElementById('ss-run-button').click()");
    assert.match(await evaluate("document.getElementById('ss-error').textContent"), /Cần gán đầy đủ loại nhãn/);
    assert.equal(await evaluate('window.ssRequests.length'), 0);
    async function labelFirst(label) {
      return evaluate(`(() => { const select = document.querySelector('.ss-label-select'); const id = select.dataset.customerId; select.value = ${JSON.stringify(String(label))}; select.dispatchEvent(new Event('change')); return Number(id); })()`);
    }
    const firstId = await labelFirst(0);
    await evaluate("document.getElementById('next').click()");
    await waitFor(`document.getElementById('page-input').value === '2' && ${idle}`);
    const secondId = await labelFirst(1);
    await evaluate("document.getElementById('next').click()");
    await waitFor(`document.getElementById('page-input').value === '3' && ${idle}`);
    const thirdId = await labelFirst(2);
    assert.equal(await evaluate("document.querySelectorAll('#ss-label-counts li').length"), 3);
    assert.ok(await evaluate("[...document.querySelectorAll('#ss-label-counts li')].every(item => item.textContent.endsWith('1 khách hàng'))"));
    const pinned = await evaluate("document.querySelector('th.ss-label-column').getBoundingClientRect().right");
    await evaluate("document.getElementById('table-region').scrollLeft = document.getElementById('table-region').scrollWidth");
    assert.ok(Math.abs(await evaluate("document.querySelector('th.ss-label-column').getBoundingClientRect().right") - pinned) < 2, 'Cột nhãn phải cố định ở bên phải khi cuộn ngang.');
    await evaluate("document.getElementById('ss-run-button').click()");
    assert.equal(await evaluate("document.getElementById('ss-options-fields').disabled && [...document.querySelectorAll('.ss-label-select')].every(select => select.disabled)"), true);
    await waitFor(`document.getElementById('table-title').textContent === 'Kết quả phân cụm SSFCM' && ${idle}`);
    await checkVisibleTable('ss_clustered');
    assert.equal(await evaluate("document.querySelector('#table-head th:nth-last-child(2)').textContent"), 'SSFCM_Label');
    assert.equal(await evaluate("document.querySelector('#table-body tr .label-cell').textContent"), '2');
    assert.equal(await evaluate("document.querySelector('.ss-label-select').value"), '2');
    assert.match(await evaluate("document.getElementById('ss-legend-text').textContent"), /0: Tiềm năng; 1: Trung thành; 2: Khách mới/);
    assert.deepEqual(await evaluate('window.ssRequests[0]'), { clusterCount: 3, clusterNames: ['Tiềm năng', 'Trung thành', 'Khách mới'], labels: [{ customerId: firstId, label: 0 }, { customerId: secondId, label: 1 }, { customerId: thirdId, label: 2 }] });
    await screenshot('ssfcm-desktop.png');
    // Switching modes must retain assignments and the successful result.
    await evaluate("document.getElementById('cluster-button').click()");
    await waitFor(`document.querySelectorAll('.ss-label-select').length === 0 && ${idle}`);
    assert.equal(await evaluate("document.getElementById('ss-options').hidden"), true);
    assert.equal(await evaluate("[...document.querySelectorAll('#table-head th')].some(cell => cell.textContent === 'Segment')"), false);
    await checkVisibleTable('processed');
    await evaluate("document.getElementById('ss-cluster-button').click()");
    await waitFor(`document.getElementById('table-title').textContent === 'Kết quả phân cụm SSFCM' && ${idle}`);
    assert.equal(await evaluate("document.getElementById('page-input').value"), '3');
    assert.equal(await evaluate("document.querySelector('.ss-label-select').value"), '2');
    await labelFirst(0);
    assert.equal(await evaluate("[...document.querySelectorAll('#table-head th')].some(cell => cell.textContent === 'SSFCM_Label')"), false);
    assert.equal(await evaluate("document.getElementById('ss-legend').hidden"), true);
    await evaluate("document.getElementById('previous').click()");
    await waitFor(`document.getElementById('page-input').value === '2' && ${idle}`);
    assert.equal(await evaluate("document.querySelector('.ss-label-select').value"), '1');
    await evaluate("document.getElementById('previous').click()");
    await waitFor(`document.getElementById('page-input').value === '1' && ${idle}`);
    assert.equal(await evaluate("document.querySelector('.ss-label-select').value"), '0');
    await evaluate("document.getElementById('ss-run-button').click()");
    assert.match(await evaluate("document.getElementById('ss-error').textContent"), /Còn thiếu: Khách mới/);
    assert.equal(await evaluate('window.ssRequests.length'), 1);
    for (const target of [2, 3]) {
      await evaluate("document.getElementById('next').click()");
      await waitFor(`document.getElementById('page-input').value === '${target}' && ${idle}`);
    }
    await labelFirst(2);
    await evaluate("document.getElementById('ss-run-button').click()");
    await waitFor(`document.getElementById('table-title').textContent === 'Kết quả phân cụm SSFCM' && ${idle}`);
    assert.equal(await evaluate('window.ssRequests.length'), 2);
    await evaluate("document.getElementById('auto-cluster-button').click()");
    assert.equal(await evaluate("document.getElementById('ss-options').hidden"), true);
    await waitFor(`document.querySelector('.tab.active').dataset.table === 'auto_clustered' && ${idle}`);
    await evaluate("document.getElementById('ss-cluster-button').click()");
    await waitFor(`document.getElementById('table-title').textContent === 'Kết quả phân cụm SSFCM' && ${idle}`);
    assert.equal(await evaluate("document.querySelector('.ss-label-select').value"), '2');
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
    assert.ok(await evaluate('document.documentElement.scrollWidth <= window.innerWidth'), 'SSFCM mobile không được tràn ngang.');
    assert.ok(await evaluate("[...document.querySelectorAll('.actions button, #ss-run-button')].every(element => { const rect = element.getBoundingClientRect(); return rect.left >= 0 && rect.right <= window.innerWidth; })"));
    await evaluate("document.getElementById('table-region').scrollLeft = document.getElementById('table-region').scrollWidth; document.getElementById('ss-options').scrollIntoView({ block: 'start' })");
    assert.ok(await evaluate("(() => { const rect = document.querySelector('td.ss-label-column').getBoundingClientRect(); return rect.left >= 0 && rect.right <= window.innerWidth; })()"));
    await screenshot('ssfcm-mobile.png');
    await checkVisibleTable('ss_clustered');
    await cdp.send('Page.reload');
    await waitFor(`document.querySelectorAll('#table-body tr').length === 50 && document.querySelector('.tab.active').dataset.table === 'raw' && ${idle}`);
    await evaluate("document.getElementById('process-button').click()");
    await waitFor(`document.querySelector('.tab.active').dataset.table === 'processed' && ${idle}`);
    await evaluate("document.getElementById('ss-cluster-button').click()");
    assert.equal(await evaluate("document.getElementById('ss-count-form').hidden"), false);
    assert.equal(await evaluate("document.getElementById('ss-cluster-count').value"), '');
    assert.deepEqual(cdp.errors, [], 'Không có lỗi JavaScript trên trình duyệt.');
    console.log('PASS: Desktop/mobile, FCM/Elbow, SSFCM đặt tên/gán nhãn nhiều trang, kiểm tra thiếu loại nhãn, giữ bản nháp khi chuyển chế độ, mã kết quả/chú thích và tải lại trang. Ảnh kiểm tra: .preview/');
  } finally {
    if (cdp) cdp.close();
    if (browserConnection) {
      await browserConnection.send('Browser.close').catch(() => {});
      browserConnection.close();
    }
    if (browser && browser.exitCode === null) browser.kill();
    bridge.close();
    await new Promise((resolve) => server.close(resolve));
    // Only remove the unique temporary browser profile created by this script.
    if (path.dirname(profile) === os.tmpdir() && path.basename(profile).startsWith('customer-lab-browser-')) {
      try { fs.rmSync(profile, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 }); } catch { /* Browser may still be releasing files. */ }
    }
  }
})().catch((error) => { console.error(error); process.exitCode = 1; });
