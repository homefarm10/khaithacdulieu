const $ = (id) => document.getElementById(id);
const format = new Intl.NumberFormat('vi-VN');
const views = {
  raw: { title: 'Dữ liệu giao dịch', kicker: 'DỮ LIỆU ĐẦU VÀO', description: 'Toàn bộ dữ liệu ban đầu, giữ nguyên các cột và giá trị từ file CSV.', note: 'Bắt đầu với dữ liệu gốc. Nhấn “Phân cụm khách hàng” để làm sạch và tính các chỉ số RFM.' },
  processed: { title: 'Hồ sơ RFM khách hàng', kicker: 'DỮ LIỆU SAU XỬ LÝ', description: 'Mỗi dòng là một khách hàng với chỉ số RFM, điểm số và nhóm Segment.', note: 'Segment được gán theo quy tắc RFM. Chọn “Phân cụm bằng FCM” để dùng mặc định 11 cụm hoặc nhập số cụm tùy chọn; chọn “Phân cụm tự động” để Elbow chọn số cụm cho FCM.' },
  clustered: { title: 'Kết quả phân cụm FCM', kicker: 'PHÂN CỤM HOÀN TẤT', description: 'Bảng RFM được bổ sung cột FCM_Label từ kết quả phân cụm.', note: 'FCM_Label là nhãn số bắt đầu từ 0 do FCM trả về. Segment là nhóm theo quy tắc RFM, được giữ nguyên.' },
  auto_clustered: { title: 'Kết quả phân cụm tự động', kicker: 'ELBOW + FCM HOÀN TẤT', description: 'Bảng khách hàng với nhãn FCM_Label, sử dụng số cụm được chọn tự động bằng Elbow.', note: 'FCM_Label là nhãn số bắt đầu từ 0 do FCM trả về. Segment là nhóm theo quy tắc RFM, được giữ nguyên.' },
};
let current = 'raw';
let page = 1;
let totalPages = 1;
let available = [];
let busy = false;
let retryAction = null;
let ssActive = false;
let rfmClusterLimit = null;
let lastTableData = null;
const ss = { count: null, names: [], labels: new Map(), hasResult: false, page: 1 };

async function api(url, method = 'GET', body) {
  const options = { method };
  if (body !== undefined) {
    options.headers = { 'Content-Type': 'application/json' };
    options.body = JSON.stringify(body);
  }
  const response = await fetch(url, options);
  const result = await response.json();
  if (!response.ok) {
    const error = new Error(result.error || 'Không thể thực hiện yêu cầu.');
    error.status = response.status;
    throw error;
  }
  return result;
}

function controls() {
  $('process-button').disabled = busy;
  $('cluster-button').hidden = !available.includes('processed');
  $('cluster-button').disabled = busy || !available.includes('processed');
  $('cluster-options-fields').disabled = busy || !available.includes('processed');
  $('ss-cluster-button').hidden = !available.includes('processed');
  $('ss-cluster-button').disabled = busy || !available.includes('processed');
  $('ss-options-fields').disabled = busy || !available.includes('processed');
  document.querySelectorAll('.ss-label-select').forEach((select) => { select.disabled = busy || !available.includes('processed'); });
  if (!available.includes('processed')) {
    $('cluster-options').hidden = true;
    $('cluster-button').setAttribute('aria-expanded', 'false');
    closeSS();
  }
  $('auto-cluster-button').hidden = !available.includes('processed');
  $('auto-cluster-button').disabled = busy || !available.includes('processed');
  document.querySelectorAll('[data-table]').forEach((button) => {
    button.disabled = busy || (button.dataset.table !== 'raw' && !available.includes(button.dataset.table));
    const active = button.dataset.table === current;
    button.classList.toggle('active', active);
    if (active) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  });
  document.querySelectorAll('[data-step]').forEach((step) => {
    const name = step.dataset.step;
    const active = name === current || (name === 'clustered' && current === 'auto_clustered');
    const complete = available.includes(name) || (name === 'clustered' && available.includes('auto_clustered'));
    step.classList.toggle('current', active);
    step.querySelector('.step-state').textContent = active ? 'Đang xem' : complete ? 'Hoàn tất' : 'Chưa chạy';
  });
  $('previous').disabled = busy || page <= 1;
  $('next').disabled = busy || page >= totalPages;
  $('page-input').disabled = busy || !available.includes(current);
  $('retry-button').disabled = busy;
}

async function run(task, message, retry) {
  if (busy) return;
  busy = true;
  $('error').hidden = true;
  $('status').hidden = false;
  $('status-text').textContent = message;
  $('table-region').setAttribute('aria-busy', 'true');
  controls();
  try {
    await task();
    retryAction = null;
  } catch (error) {
    $('error-text').textContent = error.message === 'Failed to fetch' ? 'Mất kết nối với server. Kiểm tra cửa sổ đang chạy npm start rồi thử lại.' : error.message;
    $('error').hidden = false;
    // A failed worker loses its in-memory tables; reload raw before another job.
    if (!error.status || error.status >= 500) {
      available = [];
      ss.hasResult = false;
      retryAction = () => load('raw', 1);
    } else retryAction = retry;
  } finally {
    busy = false;
    $('status').hidden = true;
    $('table-region').setAttribute('aria-busy', 'false');
    controls();
  }
}

function render(data, preserveScroll = false) {
  const scrollTop = $('table-region').scrollTop;
  const scrollLeft = $('table-region').scrollLeft;
  lastTableData = data;
  current = data.table === 'ss_clustered' ? 'processed' : data.table;
  page = data.page;
  totalPages = data.totalPages;
  available = data.available;
  rfmClusterLimit = data.rfmClusterLimit;
  const semi = ssActive && ss.names.length > 0 && current === 'processed';
  const showResult = semi && ss.hasResult && data.table === 'ss_clustered';
  if (semi) ss.page = page;
  const view = semi ? {
    title: showResult ? 'Kết quả phân cụm SSFCM' : 'Gán nhãn bán giám sát SSFCM',
    kicker: showResult ? 'SSFCM HOÀN TẤT' : 'GÁN NHÃN KHÁCH HÀNG',
    description: 'Chọn nhãn bán giám sát cho từng khách hàng tại cột bên phải.',
    note: showResult ? `SSFCM_Label là mã cụm bắt đầu từ 0. Số cụm: ${ss.count}; m = 2. Các khách hàng đã gán được giữ đúng nhãn.` : 'Gán ít nhất một khách hàng cho mỗi loại nhãn trước khi chạy SSFCM. Có thể gán nhãn ở nhiều trang khác nhau.',
  } : views[current];
  $('table-title').textContent = view.title;
  $('table-caption').textContent = view.title;
  $('table-kicker').textContent = view.kicker;
  $('table-description').textContent = view.description;
  $('note-text').textContent = view.note + (current === 'clustered' ? ` Số cụm: ${data.clusterCount}; m = 1.5.` : '');
  if (current === 'auto_clustered') {
    $('note-text').textContent += ` Số cụm Elbow đã chọn: ${data.autoClusterCount}; m = 2.`;
    if (data.elbow?.warning) $('note-text').textContent += ` ${data.elbow.warning}`;
  }
  $('ss-legend').hidden = !showResult;
  $('ss-legend-text').textContent = showResult ? 'Chú thích nhãn — ' + ss.names.map((name, index) => `${index}: ${name}`).join('; ') : '';
  const indices = data.columns.map((_, index) => index).filter((index) => !semi || (data.columns[index] !== 'Segment' && (data.columns[index] !== 'SSFCM_Label' || showResult)));
  const columns = indices.map((index) => data.columns[index]);
  if (semi) columns.push('Chọn nhãn bán giám sát');
  $('table-head').replaceChildren();
  $('table-body').replaceChildren();
  const header = document.createElement('tr');
  ['STT', ...columns].forEach((column) => {
    const cell = document.createElement('th');
    cell.scope = 'col';
    cell.textContent = column;
    if (column === 'Chọn nhãn bán giám sát') cell.className = 'ss-label-column';
    header.append(cell);
  });
  $('table-head').append(header);
  const rows = document.createDocumentFragment();
  data.rows.forEach((row, index) => {
    const tr = document.createElement('tr');
    const ordinal = document.createElement('td');
    ordinal.textContent = format.format((page - 1) * data.pageSize + index + 1);
    tr.append(ordinal);
    indices.forEach((column) => {
      const value = row[column];
      const cell = document.createElement('td');
      cell.textContent = value == null ? '' : String(value);
      if (value == null || value === '') cell.className = 'missing';
      if (['FCM_Label', 'SSFCM_Label'].includes(data.columns[column])) cell.className = 'label-cell';
      tr.append(cell);
    });
    if (semi) {
      const customerId = row[data.columns.indexOf('Customer ID')];
      const key = String(customerId);
      const cell = document.createElement('td');
      cell.className = 'ss-label-column';
      const select = document.createElement('select');
      select.className = 'ss-label-select';
      select.id = `ss-label-${key}`;
      select.dataset.customerId = key;
      select.setAttribute('aria-label', `Nhãn bán giám sát cho khách hàng ${key}`);
      select.append(new Option('Chưa gán nhãn', ''));
      ss.names.forEach((name, label) => select.append(new Option(name, String(label))));
      select.value = ss.labels.has(key) ? String(ss.labels.get(key)) : '';
      select.disabled = busy;
      select.addEventListener('change', () => {
        if (select.value === '') ss.labels.delete(key);
        else ss.labels.set(key, Number(select.value));
        const hadResult = ss.hasResult;
        ss.hasResult = false;
        $('ss-error').hidden = true;
        updateSSCounts();
        if (hadResult) {
          render(lastTableData, true);
          $(select.id)?.focus({ preventScroll: true });
        }
      });
      cell.append(select);
      tr.append(cell);
    }
    rows.append(tr);
  });
  $('table-body').append(rows);
  $('empty').hidden = data.total !== 0;
  $('row-count').textContent = `${format.format(data.total)} ${current === 'raw' ? 'giao dịch' : 'khách hàng'} · ${columns.length} cột`;
  $('range').textContent = data.total ? `${format.format((page - 1) * 50 + 1)}–${format.format(Math.min(page * 50, data.total))} / ${format.format(data.total)} dòng` : '0 dòng';
  $('page-input').value = page;
  $('page-input').max = totalPages;
  $('page-total').textContent = `/ ${format.format(totalPages)}`;
  $('table-region').scrollTop = preserveScroll ? scrollTop : 0;
  if (preserveScroll) $('table-region').scrollLeft = scrollLeft;
}

async function fetchTable(table, targetPage) {
  if (table === 'processed' && ssActive && ss.names.length > 0 && ss.hasResult) table = 'ss_clustered';
  render(await api(`/api/table?table=${encodeURIComponent(table)}&page=${targetPage}`));
}
function load(table, targetPage = 1) {
  return run(() => fetchTable(table, targetPage), 'Đang tải dữ liệu…', () => load(table, targetPage));
}
function processData() {
  closeSS();
  return run(async () => {
    const meta = await api('/api/process', 'POST');
    available = meta.available;
    await fetchTable('processed', 1);
  }, 'Đang làm sạch giao dịch và tính RFM. Vui lòng chờ…', processData);
}
function clusterData(clusterCount = 11) {
  $('cluster-count-error').hidden = true;
  return run(async () => {
    const meta = await api('/api/cluster', 'POST', { clusterCount });
    available = meta.available;
    await fetchTable('clustered', 1);
  }, `Đang chuẩn hóa RFM và phân cụm FCM với ${clusterCount} cụm. Vui lòng chờ…`, () => clusterData(clusterCount));
}
function autoClusterData() {
  closeSS();
  $('cluster-options').hidden = true;
  $('cluster-button').setAttribute('aria-expanded', 'false');
  return run(async () => {
    const meta = await api('/api/cluster/auto', 'POST');
    available = meta.available;
    await fetchTable('auto_clustered', 1);
  }, 'Đang dùng Elbow tìm số cụm và phân cụm FCM. Vui lòng chờ…', autoClusterData);
}
$('process-button').addEventListener('click', processData);
$('cluster-button').addEventListener('click', () => {
  const wasSS = ssActive;
  closeSS();
  $('cluster-options').hidden = !$('cluster-options').hidden;
  $('cluster-button').setAttribute('aria-expanded', String(!$('cluster-options').hidden));
  if (wasSS && current === 'processed') load('processed', page);
});
$('default-cluster-button').addEventListener('click', () => clusterData());
$('cluster-count').addEventListener('input', () => {
  $('cluster-count-error').hidden = true;
  $('cluster-count').removeAttribute('aria-invalid');
});
$('custom-cluster-form').addEventListener('submit', (event) => {
  event.preventDefault();
  if (busy) return;
  const count = $('cluster-count').valueAsNumber;
  if (!Number.isSafeInteger(count) || count < 2) {
    $('cluster-count-error').textContent = 'Vui lòng nhập số cụm là số nguyên từ 2 trở lên.';
    $('cluster-count-error').hidden = false;
    $('cluster-count').setAttribute('aria-invalid', 'true');
    $('cluster-count').focus();
    return;
  }
  $('cluster-count').removeAttribute('aria-invalid');
  clusterData(count);
});
$('auto-cluster-button').addEventListener('click', autoClusterData);
$('retry-button').addEventListener('click', () => retryAction?.());
document.querySelectorAll('[data-table]').forEach((button) => button.addEventListener('click', () => {
  if (button.dataset.table !== 'processed') closeSS();
  load(button.dataset.table);
}));
$('previous').addEventListener('click', () => load(current, page - 1));
$('next').addEventListener('click', () => load(current, page + 1));
$('page-form').addEventListener('submit', (event) => {
  event.preventDefault();
  const target = Number($('page-input').value);
  if (Number.isInteger(target) && target >= 1 && target <= totalPages) load(current, target);
});
function closeSS() {
  ssActive = false;
  $('ss-options').hidden = true;
  $('ss-cluster-button').setAttribute('aria-expanded', 'false');
  $('ss-legend').hidden = true;
}

function showSSError(message, input) {
  $('ss-error').textContent = message;
  $('ss-error').hidden = false;
  input?.focus();
}

function updateSSCounts() {
  const counts = Array(ss.count).fill(0);
  ss.labels.forEach((label) => counts[label]++);
  $('ss-label-counts').replaceChildren();
  ss.names.forEach((name, label) => {
    const item = document.createElement('li');
    item.textContent = `${label}: ${name} — ${format.format(counts[label])} khách hàng`;
    $('ss-label-counts').append(item);
  });
  return counts;
}

$('ss-cluster-button').addEventListener('click', () => {
  if (ssActive) {
    closeSS();
    if (current === 'processed') load('processed', page);
    return;
  }
  ssActive = true;
  $('ss-options').hidden = false;
  $('ss-cluster-button').setAttribute('aria-expanded', 'true');
  $('cluster-options').hidden = true;
  $('cluster-button').setAttribute('aria-expanded', 'false');
  if (ss.names.length > 0) load('processed', ss.page);
  else if (ss.count === null) $('ss-cluster-count').focus();
});

$('ss-count-form').addEventListener('submit', (event) => {
  event.preventDefault();
  if (busy || ss.count !== null) return;
  const count = $('ss-cluster-count').valueAsNumber;
  if (!Number.isSafeInteger(count) || count < 2) {
    showSSError('Số cụm phải là số nguyên từ 2 trở lên.', $('ss-cluster-count'));
    return;
  }
  if (count > rfmClusterLimit) {
    showSSError(`Dữ liệu chỉ hỗ trợ tối đa ${rfmClusterLimit} cụm SSFCM.`, $('ss-cluster-count'));
    return;
  }
  ss.count = count;
  $('ss-error').hidden = true;
  $('ss-count-form').hidden = true;
  $('ss-names-form').hidden = false;
  const fields = document.createDocumentFragment();
  for (let index = 0; index < count; index++) {
    const field = document.createElement('div');
    field.className = 'ss-name-field';
    const label = document.createElement('label');
    label.htmlFor = `ss-name-${index}`;
    label.textContent = `Tên cụm ${index + 1} (nhãn ${index})`;
    const input = document.createElement('input');
    input.id = label.htmlFor;
    input.type = 'text';
    input.required = true;
    input.setAttribute('aria-describedby', 'ss-error');
    field.append(label, input);
    fields.append(field);
  }
  $('ss-name-inputs').replaceChildren(fields);
  $('ss-name-0').focus();
});

$('ss-names-form').addEventListener('submit', (event) => {
  event.preventDefault();
  if (busy || ss.names.length > 0) return;
  const inputs = [...$('ss-name-inputs').querySelectorAll('input')];
  const names = inputs.map((input) => input.value.trim());
  const empty = names.findIndex((name) => !name);
  if (empty >= 0) {
    showSSError('Cần nhập đủ tên cho từng cụm.', inputs[empty]);
    return;
  }
  if (new Set(names.map((name) => name.normalize('NFC').toLowerCase())).size !== ss.count) {
    showSSError('Tên các cụm không được trùng nhau.', inputs[0]);
    return;
  }
  ss.names = names;
  $('ss-names-form').hidden = true;
  $('ss-label-controls').hidden = false;
  $('ss-error').hidden = true;
  updateSSCounts();
  load('processed', 1);
});

function runSS() {
  if (busy || ss.names.length === 0) return;
  const counts = updateSSCounts();
  const missing = ss.names.filter((_, label) => counts[label] === 0);
  if (missing.length) {
    showSSError('Cần gán đầy đủ loại nhãn. Còn thiếu: ' + missing.join('; '));
    return;
  }
  $('ss-error').hidden = true;
  const payload = { clusterCount: ss.count, clusterNames: ss.names, labels: [...ss.labels].map(([customerId, label]) => ({ customerId: Number(customerId), label })) };
  return run(async () => {
    const meta = await api('/api/cluster/ss', 'POST', payload);
    available = meta.available;
    ss.hasResult = true;
    await fetchTable('processed', page);
  }, 'Đang phân cụm SSFCM với các nhãn bạn đã chọn. Vui lòng chờ…', runSS);
}
$('ss-run-button').addEventListener('click', runSS);
load('raw');
