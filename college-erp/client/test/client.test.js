import assert from 'node:assert/strict';
import { after, afterEach, before, beforeEach, test } from 'node:test';
import React from 'react';
import { act, create } from 'react-test-renderer';
import { createServer } from 'vite';

let vite, App, apiClient, MemoryRouter;
let renderer;
let desktopMedia;
const student = { _id: 'student-1', admissionNo: 'S001', name: 'Aarav Sharma', batch: 'CSE', section: 'A', year: 1 };
const attendance = { overall: 75, present: 1499, absent: 501, total: 2000, belowThreshold: 1, subjects: [{ subject: { _id: 'subject-1', name: 'Mathematics', code: 'MA101' }, present: 1499, absent: 501, total: 2000, percentage: 75 }], history: [] };
const emptyAttendance = { overall: 0, present: 0, absent: 0, total: 0, belowThreshold: 0, subjects: [], history: [] };
const response = (status, body) => ({ status, ok: status >= 200 && status < 300, json: async () => body });
const textContent = (node) => typeof node === 'string' ? node : node.children.map(textContent).join('');

before(async () => {
  vite = await createServer({ configFile: false, esbuild: { jsx: 'automatic' }, server: { middlewareMode: true, hmr: false }, appType: 'custom', optimizeDeps: { noDiscovery: true, entries: [] }, ssr: { noExternal: ['react-router-dom', 'react-router'], resolve: { conditions: ['module', 'import'] } } });
  ({ MemoryRouter } = await vite.ssrLoadModule('react-router-dom'));
  ({ default: App } = await vite.ssrLoadModule('/src/App.jsx'));
  apiClient = await vite.ssrLoadModule('/src/api.js');
});
after(async () => { await vite?.close(); });
beforeEach(() => {
  const storage = new Map();
  globalThis.localStorage = { getItem: (key) => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value), removeItem: (key) => storage.delete(key) };
  globalThis.window = Object.assign(new EventTarget(), { scrollTo() {} });
  globalThis.document = Object.assign(new EventTarget(), { body: { style: { overflow: 'auto' } } });
  desktopMedia = Object.assign(new EventTarget(), { matches: false, media: '(min-width: 651px)' });
  window.matchMedia = () => desktopMedia;
  apiClient.setToken('original-token');
});

afterEach(async () => { if (renderer) { await act(async () => renderer.unmount()); renderer = null; } });

async function open(path, data = {}) {
  globalThis.fetch = async (url) => {
    if (url.endsWith('/auth/me')) return response(200, student);
    if (url.endsWith('/dashboard')) return response(200, { student, attendance, todaySchedule: [], circulars: [], ...data });
    if (url.endsWith('/attendance')) return response(200, data.attendance || attendance);
    if (url.endsWith('/timetable')) return response(200, data.slots || []);
    for (const resource of ['marks', 'syllabus', 'calendar', 'circulars']) {
      if (url.endsWith(`/${resource}`)) return response(200, data[resource] || []);
    }
    if (url.endsWith('/institute')) return response(200, data.institute ?? null);
    throw new Error(`Unexpected request: ${url}`);
  };
  return mount(path);
}

async function mount(path) {
  await act(async () => { renderer = create(React.createElement(MemoryRouter, { initialEntries: [path] }, React.createElement(App))); });
  return renderer.root;
}

async function fillPasswordForm(root) {
  await act(async () => {
    root.findByProps({ id: 'current-password' }).props.onChange({ target: { value: 'demo123' } });
    root.findByProps({ id: 'new-password' }).props.onChange({ target: { value: 'new-password' } });
    root.findByProps({ id: 'confirm-password' }).props.onChange({ target: { value: 'new-password' } });
  });
}

test('an expired session during change-password clears authentication', async () => {
  let expired = 0;
  window.addEventListener('instiora:session-expired', () => expired++);
  globalThis.fetch = async () => response(401, { message: 'Invalid or expired token.' });
  await assert.rejects(apiClient.api('/auth/change-password', { method: 'POST', body: { currentPassword: 'demo123', newPassword: 'new-password' } }), /Invalid or expired token/);
  assert.equal(apiClient.getToken(), null);
  assert.equal(expired, 1);
});

test('a rejected current password keeps the authenticated session', async () => {
  globalThis.fetch = async () => response(400, { message: 'Current password is incorrect.' });
  await assert.rejects(apiClient.api('/auth/change-password', { method: 'POST', body: {} }), /Current password is incorrect/);
  assert.equal(apiClient.getToken(), 'original-token');
});

test('an expired Settings submission returns the student to sign in', async () => {
  const root = await open('/settings');
  await fillPasswordForm(root);
  globalThis.fetch = async (url) => {
    assert.ok(url.endsWith('/auth/change-password'));
    return response(401, { message: 'Invalid or expired token.' });
  };
  await act(async () => root.findByType('form').props.onSubmit({ preventDefault() {} }));
  assert.equal(root.findByProps({ id: 'admissionNo' }).type, 'input');
});

test('a login rejection does not expire an existing session', async () => {
  globalThis.fetch = async () => response(401, { message: 'Invalid credentials.' });
  await assert.rejects(apiClient.api('/auth/login', { method: 'POST', body: {} }), /Invalid credentials/);
  assert.equal(apiClient.getToken(), 'original-token');
});

test('a late unauthorized response cannot sign out a newer login', async () => {
  let finish;
  globalThis.fetch = () => new Promise((resolve) => { finish = resolve; });
  const pending = apiClient.api('/attendance');
  apiClient.setToken('new-session-token');
  finish(response(401, { message: 'Expired token.' }));
  await assert.rejects(pending, /Expired token/);
  assert.equal(apiClient.getToken(), 'new-session-token');
});

test('widening the viewport closes the drawer and restores body scrolling', async () => {
  const root = await open('/settings');
  const menu = root.findByProps({ 'aria-controls': 'student-navigation' });
  await act(async () => menu.props.onClick());
  assert.equal(document.body.style.overflow, 'hidden');
  desktopMedia.matches = true;
  await act(async () => desktopMedia.dispatchEvent(new Event('change')));
  assert.equal(document.body.style.overflow, 'auto');
  assert.equal(menu.props['aria-expanded'], false);
});

test('selecting the current route from the drawer closes it and restores scrolling', async () => {
  const root = await open('/settings');
  const menu = root.findByProps({ 'aria-controls': 'student-navigation' });
  await act(async () => menu.props.onClick());
  const currentRoute = root.find((node) => node.type === 'a' && node.props['aria-current'] === 'page');
  await act(async () => currentRoute.props.onClick({ button: 0, preventDefault() {} }));
  assert.equal(menu.props['aria-expanded'], false);
  assert.equal(document.body.style.overflow, 'auto');
});

test('opening the mobile drawer makes the page inert until Escape closes it', async () => {
  const root = await open('/settings');
  const menu = root.findByProps({ 'aria-controls': 'student-navigation' });
  const main = root.findByProps({ className: 'main-shell' });
  await act(async () => menu.props.onClick());
  assert.equal(root.findByProps({ role: 'dialog' }).props['aria-modal'], true);
  assert.equal(main.props.inert, '');
  await act(async () => document.dispatchEvent(Object.assign(new Event('keydown'), { key: 'Escape' })));
  assert.equal(menu.props['aria-expanded'], false);
  assert.equal(main.props.inert, undefined);
});

test('attendance below 75 percent stays at risk when the display rounds to 75', async () => {
  const root = await open('/attendance');
  const bars = root.findAllByProps({ role: 'progressbar' });
  assert.equal(bars.length, 2);
  for (const bar of bars) assert.match(bar.props.className, /warning/);
  assert.equal(root.findAll((node) => node.type === 'span' && node.props.className === 'text-danger').length, 1);
});

test('dashboard status uses exact attendance counts at the threshold', async () => {
  const root = await open('/dashboard');
  const badge = root.find((node) => node.type === 'span' && node.props.className?.includes('small-badge'));
  assert.match(badge.props.className, /danger-badge/);
  assert.deepEqual(badge.children, ['Needs attention']);
});

test('exactly 75 percent and no attendance records are not shown as at risk', async () => {
  const exact = { ...attendance, present: 3, absent: 1, total: 4, belowThreshold: 0, subjects: [{ ...attendance.subjects[0], present: 3, absent: 1, total: 4 }] };
  let root = await open('/attendance', { attendance: exact });
  assert.equal(root.findAll((node) => node.props.role === 'progressbar' && node.props.className.includes('warning')).length, 0);
  await act(async () => renderer.unmount()); renderer = null;
  root = await open('/dashboard', { attendance: { ...exact, overall: 0, present: 0, absent: 0, total: 0, subjects: [] } });
  assert.deepEqual(root.find((node) => node.type === 'span' && node.props.className?.includes('small-badge')).children, ['No records']);
});

test('an open timetable updates its highlighted academic day at IST midnight', async (context) => {
  context.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.UTC(2026, 10, 26, 18, 29, 59) });
  const root = await open('/timetable', { slots: [{ _id: 'slot-1', day: 'Thu', period: 1, startTime: '09:00', endTime: '10:00', subject: { name: 'Mathematics', code: 'MA101' } }] });
  const highlightedDay = () => root.find((node) => node.type === 'th' && node.props.className === 'today-col').children[0];
  assert.equal(highlightedDay(), 'Thu');
  await act(async () => context.mock.timers.tick(1100));
  assert.equal(highlightedDay(), 'Fri');
});

test('an open dashboard reloads its schedule at IST midnight', async (context) => {
  context.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.UTC(2026, 10, 26, 18, 29, 59) });
  const root = await open('/dashboard');
  globalThis.fetch = async (url) => {
    assert.ok(url.endsWith('/dashboard'));
    return response(200, { student, attendance, circulars: [], todaySchedule: [{ _id: 'slot-fri', startTime: '09:00', endTime: '10:00', subject: { name: 'Friday class' } }] });
  };
  await act(async () => context.mock.timers.tick(1100));
  assert.equal(root.findAll((node) => node.type === 'strong' && node.children.includes('Friday class')).length, 1);
});

test('Sunday does not highlight any Monday to Saturday timetable column', async (context) => {
  context.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.UTC(2026, 10, 28, 18, 30) });
  const root = await open('/timetable', { slots: [{ _id: 'slot-1', day: 'Sat', period: 1, startTime: '09:00', endTime: '10:00', subject: { name: 'Mathematics', code: 'MA101' } }] });
  assert.equal(root.findAll((node) => node.type === 'th' && node.props.className === 'today-col').length, 0);
});

for (const [path, titles] of [
  ['/dashboard', ['No attendance recorded', 'A clear day ahead', 'All caught up']],
  ['/attendance', ['No attendance recorded', 'No matching attendance records']],
  ['/marks', ['Your results are on their way']],
  ['/timetable', ['Your timetable is on its way']],
  ['/syllabus', ['Your learning roadmap is coming']],
  ['/calendar', ['A little room on the calendar']],
  ['/circulars', ['You’re all caught up']],
  ['/contact', ['Contact details are coming']],
]) {
  test(`${path} renders its empty response without an error or loading state`, async () => {
    const root = await open(path, { attendance: emptyAttendance });
    const headings = root.findAllByType('h3').map(textContent);
    for (const title of titles) assert.ok(headings.includes(title), `Missing empty state: ${title}`);
    assert.equal(root.findAllByProps({ role: 'alert' }).length, 0);
    assert.equal(root.findAllByProps({ role: 'status' }).length, 0);
  });
}

test('a pending resource stays in a loading state until its response arrives', async () => {
  let finish;
  globalThis.fetch = async (url) => {
    if (url.endsWith('/auth/me')) return response(200, student);
    assert.ok(url.endsWith('/marks'));
    return new Promise((resolve) => { finish = resolve; });
  };
  const root = await mount('/marks');
  assert.match(textContent(root.findByProps({ role: 'status' })), /Getting everything ready/);
  assert.equal(root.findAllByProps({ role: 'alert' }).length, 0);
  await act(async () => finish(response(200, [])));
  assert.equal(root.findAllByProps({ role: 'status' }).length, 0);
  assert.ok(root.findAllByType('h3').map(textContent).includes('Your results are on their way'));
});

test('marks scores round half a tenth up in both the assessment and combined results', async () => {
  const root = await open('/marks', {
    marks: [{ _id: 'mark-1', subject: { _id: 'subject-1', name: 'Mathematics', code: 'MA101' }, exam: 'Mid Semester', obtained: 201, max: 400, percentage: 50.3 }],
  });
  assert.equal(textContent(root.findByProps({ className: 'marks-overview' }).findByType('strong')), '50.3%');
  assert.equal(textContent(root.findByProps({ className: 'score-badge' })), '50.3%');
});

test('fractional assessments are summed before rounding the combined score', async () => {
  const subject = { _id: 'subject-1', name: 'Mathematics', code: 'MA101' };
  const root = await open('/marks', {
    marks: [
      { _id: 'mark-1', subject, exam: 'Quiz 1', obtained: 0.1, max: 6.4, percentage: 1.6 },
      { _id: 'mark-2', subject, exam: 'Quiz 2', obtained: 0.7, max: 6.4, percentage: 10.9 },
    ],
  });
  assert.equal(textContent(root.findByProps({ className: 'marks-overview' }).findByType('strong')), '6.3%');
});

test('fractional assessments without an API percentage round half a tenth up', async () => {
  const root = await open('/marks', {
    marks: [{ _id: 'mark-1', subject: { _id: 'subject-1', name: 'Mathematics', code: 'MA101' }, exam: 'Quiz', obtained: 1.1, max: 17.6 }],
  });
  assert.equal(textContent(root.findByProps({ className: 'score-badge' })), '6.3%');
});

test('a resource network outage can be retried and displays the recovered records', async () => {
  let attempts = 0;
  globalThis.fetch = async (url) => {
    if (url.endsWith('/auth/me')) return response(200, student);
    assert.ok(url.endsWith('/marks'));
    attempts++;
    if (attempts === 1) throw new TypeError('Failed to fetch');
    return response(200, [{ _id: 'mark-1', subject: { _id: 'subject-1', name: 'Mathematics', code: 'MA101' }, exam: 'Mid Semester', obtained: 42, max: 50 }]);
  };
  const root = await mount('/marks');
  assert.match(textContent(root.findByProps({ role: 'alert' })), /We could not reach the server/);
  const retry = root.find((node) => node.type === 'button' && textContent(node) === 'Try again');
  await act(async () => retry.props.onClick());
  assert.equal(attempts, 2);
  assert.equal(root.findAllByProps({ role: 'alert' }).length, 0);
  assert.ok(root.findAllByType('h2').map(textContent).includes('Mathematics'));
  assert.ok(root.findAllByType('td').map(textContent).includes('Mid Semester'));
  assert.ok(root.findAllByType('span').map(textContent).includes('84%'));
  assert.equal(apiClient.getToken(), 'original-token');
});

test('a protected route without a token shows sign in without making a request', async () => {
  apiClient.setToken(null);
  let requests = 0;
  globalThis.fetch = async () => { requests++; throw new Error('No request expected'); };
  const root = await mount('/attendance');
  assert.equal(root.findByProps({ id: 'admissionNo' }).type, 'input');
  assert.equal(root.findByProps({ id: 'password' }).type, 'input');
  assert.equal(requests, 0);
});

test('sign in trims the admission number and opens the dashboard with the returned token', async () => {
  apiClient.setToken(null);
  const requests = [];
  globalThis.fetch = async (url, options) => {
    requests.push({ url, options });
    if (url.endsWith('/auth/login')) return response(200, { token: 'signed-in-token', student });
    assert.ok(url.endsWith('/dashboard'));
    return response(200, { student, attendance: emptyAttendance, todaySchedule: [], circulars: [] });
  };
  const root = await mount('/login');
  await act(async () => {
    root.findByProps({ id: 'admissionNo' }).props.onChange({ target: { value: ' S001 ' } });
    root.findByProps({ id: 'password' }).props.onChange({ target: { value: 'demo123' } });
  });
  await act(async () => root.findByType('form').props.onSubmit({ preventDefault() {} }));
  assert.equal(apiClient.getToken(), 'signed-in-token');
  assert.deepEqual(JSON.parse(requests[0].options.body), { admissionNo: 'S001', password: 'demo123' });
  assert.equal(requests[0].options.method, 'POST');
  assert.equal(requests[0].options.headers.Authorization, undefined);
  assert.equal(requests[1].options.headers.Authorization, 'Bearer signed-in-token');
  assert.equal(root.findAllByProps({ id: 'admissionNo' }).length, 0);
  assert.ok(root.findAllByType('h3').map(textContent).includes('A clear day ahead'));
});

test('rejected sign in shows the server error and allows another submission', async () => {
  apiClient.setToken(null);
  globalThis.fetch = async (url) => {
    assert.ok(url.endsWith('/auth/login'));
    return response(401, { message: 'Invalid admission number or password.' });
  };
  const root = await mount('/login');
  await act(async () => {
    root.findByProps({ id: 'admissionNo' }).props.onChange({ target: { value: 'S001' } });
    root.findByProps({ id: 'password' }).props.onChange({ target: { value: 'wrong-password' } });
  });
  await act(async () => root.findByType('form').props.onSubmit({ preventDefault() {} }));
  assert.equal(textContent(root.findByProps({ role: 'alert' })), 'Invalid admission number or password.');
  assert.equal(root.findByProps({ className: 'button primary login-button' }).props.disabled, false);
  assert.equal(root.findByProps({ id: 'password' }).props.value, 'wrong-password');
  assert.equal(apiClient.getToken(), null);
});

test('refreshing a protected route restores the student from the retained token', async () => {
  const requests = [];
  globalThis.fetch = async (url, options) => {
    requests.push({ url, options });
    if (url.endsWith('/auth/me')) return response(200, student);
    assert.ok(url.endsWith('/marks'));
    return response(200, []);
  };
  await mount('/marks');
  await act(async () => renderer.unmount()); renderer = null;
  const root = await mount('/marks');
  assert.equal(requests.filter(({ url }) => url.endsWith('/auth/me')).length, 2);
  assert.equal(requests.filter(({ url }) => url.endsWith('/marks')).length, 2);
  for (const { options } of requests) assert.equal(options.headers.Authorization, 'Bearer original-token');
  assert.equal(root.findAllByProps({ id: 'admissionNo' }).length, 0);
  assert.ok(root.findAllByType('h3').map(textContent).includes('Your results are on their way'));
});

test('an authenticated visit to sign in redirects to the dashboard', async () => {
  const root = await open('/login');
  assert.equal(root.findAllByProps({ id: 'admissionNo' }).length, 0);
  assert.ok(root.findAllByType('h3').map(textContent).includes('A clear day ahead'));
});

test('a session check outage offers reload and a working return to sign in', async () => {
  let reloads = 0;
  window.location = { reload: () => reloads++ };
  globalThis.fetch = async (url) => {
    assert.ok(url.endsWith('/auth/me'));
    throw new TypeError('Failed to fetch');
  };
  const root = await mount('/marks');
  assert.equal(textContent(root.findByType('h2')), 'Your workspace is taking a moment');
  assert.match(textContent(root.findByType('p')), /We could not reach the server/);
  await act(async () => root.find((node) => node.type === 'button' && textContent(node) === 'Try again').props.onClick());
  assert.equal(reloads, 1);
  await act(async () => root.find((node) => node.type === 'button' && textContent(node) === 'Back to sign in').props.onClick());
  assert.equal(root.findByProps({ id: 'admissionNo' }).type, 'input');
  assert.equal(apiClient.getToken(), null);
});

for (const [status, message] of [
  [200, 'Your password has been updated.'],
  [400, 'Current password is incorrect.'],
]) {
  test(`Settings handles a ${status} password submission and keeps the session`, async () => {
    const root = await open('/settings');
    await fillPasswordForm(root);
    let submitted;
    globalThis.fetch = async (url, options) => {
      assert.ok(url.endsWith('/auth/change-password'));
      submitted = options;
      return response(status, { message });
    };
    await act(async () => root.findByType('form').props.onSubmit({ preventDefault() {} }));
    assert.equal(submitted.method, 'POST');
    assert.equal(submitted.headers.Authorization, 'Bearer original-token');
    assert.deepEqual(JSON.parse(submitted.body), { currentPassword: 'demo123', newPassword: 'new-password' });
    assert.equal(textContent(root.findByProps({ role: status === 200 ? 'status' : 'alert' })), message);
    assert.equal(root.findByProps({ id: 'current-password' }).props.value, status === 200 ? '' : 'demo123');
    assert.equal(root.findByProps({ id: 'new-password' }).props.value, status === 200 ? '' : 'new-password');
    assert.equal(root.findByProps({ id: 'confirm-password' }).props.value, status === 200 ? '' : 'new-password');
    assert.equal(root.findByType('form').findByType('button').props.disabled, false);
    assert.equal(apiClient.getToken(), 'original-token');
  });
}
