# Instiora QA report for 26 November 2026

The findings below cover the initial QA pass and the final regression on 26 November 2026. Verification used a clean Windows clone and isolated MongoDB data for repeatable seed and write checks.

## Reproduced bugs and fixes

| # | Area | Symptom | Root cause | Fix | Status |
|---|---|---|---|---|---|
| 1 | Server | A correctly signed JWT with a malformed student subject returned 500. | The subject reached Mongoose without validating its ObjectId shape. | Validate a 24-character hexadecimal subject before looking up the student; return 401. Unit tests and curl replay pass. | Fixed |
| 2 | Server | A password longer than 72 UTF-8 bytes could authenticate using only its bcrypt prefix. | bcrypt silently truncates input after 72 bytes. | Reject overlong login/current passwords and validate new passwords by UTF-8 byte count. Curl tests cover ASCII and multibyte boundaries and password change/revert. | Fixed |
| 3 | Server | JSON larger than the configured 32 KB limit returned 500. | The error handler treated the body parser's size error as an internal failure. | Return 413 with a clear message for `entity.too.large`. Unit test and oversized curl request pass. | Fixed |
| 4 | Staff | Admin and student attendance could disagree: 9/16 displayed 56.2% versus 56.3%. | Python's ties-to-even rounding differed from JavaScript's half-up calculation. | Use the same half-up arithmetic as the API. Unit test, 2,003,000 arithmetic comparisons and live isolated API comparison pass. | Fixed |
| 5 | Client | An expired token during Settings password submission left the student signed in. | Password changes were excluded from the common 401 session-expiry handler. | Apply expiry handling to every protected request. Settings/API regression tests pass. | Fixed |
| 6 | Client | A late 401 from an earlier request could sign out a newly authenticated session. | The response handler cleared the current token without checking which token made the request. | Capture the request token and expire only its matching active session. Delayed-response regression test passes. | Fixed |
| 7 | Client | Opening the mobile menu and widening to desktop could leave the page unable to scroll. | Body scroll locking survived the drawer's responsive transition. | Close the drawer at the desktop breakpoint and restore the prior body overflow. Renderer test and 375px-to-1440px browser check pass. | Fixed |
| 8 | Client | Attendance just below 75% could round to 75% and show an on-track status. | Warning comparisons used the rounded display percentage. | Compare exact present/total counts for warnings while retaining rounded labels. Boundary tests below/exactly 75% and zero records pass. | Fixed |
| 9 | Client | A tab left open across IST midnight retained yesterday's header, timetable highlight and schedule. | Academic-day values were calculated only when components initially rendered. | Share a day value refreshed at midnight/on focus and reload the dashboard for a changed day. Simulated IST midnight and Saturday/Sunday tests pass. | Fixed |
| 10 | Setup / client tooling | The README allowed Node versions unsupported by the installed lint dependencies. | It said Node 20 minimum and any Node 22, but ESLint 10 requires specific minor releases. | Document `^20.19.0 || ^22.13.0 || >=24`, recommend Node 24 LTS, and refresh verification prerequisites/commands. Checked both lockfiles' engines. | Fixed |
| 11 | Client | Login from Vite's printed `127.0.0.1` address failed in a clean setup. | The example sent a direct API request while the server allowed the `localhost` origin. | Default `VITE_API_URL` to the existing same-origin Vite proxy. Browser login passed on the printed address. | Fixed |
| 12 | Server / staff | 201 present out of 400 counted lectures displayed as 50.2% instead of 50.3%. | Scaling after floating-point division moved exact midpoints below the rounding boundary. | Scale integer counts first. Server and Python tests cover 201/400, and Python also verifies 203/400 rounds to 50.8%. The seeded values match across panels. | Fixed |
| 13 | Server / client | Decimal marks and weighted combined scores rounded down at exact half-tenth boundaries. | Binary floating-point distorted both individual ratios and sums of decimal marks. | Share exact decimal arithmetic, then round once. Curl and rendering tests cover exact midpoints and a genuinely lower score. | Fixed |
| 14 | Server | One dashboard response could show Saturday notices with Sunday attendance and schedule. | The request read the clock separately for the notice date, attendance cutoff and timetable weekday. | Derive all three from one timestamp. A curl regression forces IST midnight during the request. | Fixed |
| 15 | Server | A seed that crossed IST midnight shifted the attendance window and reported a different seed date. | Each date offset recalculated the current day. | Capture the date once per seed. The forced rollover and two matching same-day seed runs passed. | Fixed |
| 16 | Staff | Attendance, marks, syllabus and institute forms could silently discard pending edits when another session changed the underlying data. | Streamlit reloaded form defaults on submit, invalidating edits against the earlier values. | Compare the last displayed data with the submit-time data and show a conflict when it changes. AppTest reproduced the conflict in all four forms and verified a successful attendance retry. | Fixed |
| 17 | Staff | Newly created syllabus and institute records displayed both a save confirmation and a stale empty state. | Successful writes left the render showing its pre-save query result. | Rerun with a one-time success message. AppTest checks that the previous empty state is gone. | Fixed |
| 18 | Staff | A custom exam name with surrounding spaces failed to prefill existing results. | Save trimmed the exam name while lookup used the raw input. | Trim before lookup and save. AppTest recovered existing scores and the maximum for a space-padded exam name. | Fixed |
| 19 | Staff | The marks form could retain an outdated maximum after another session changed it. | The maximum widget key tracked the class and exam but ignored the current saved maximum. | Track the loaded maximum in the widget key. AppTest verified refresh from 100 to 110. | Fixed |
| 20 | Client | Selecting the active mobile menu item left the drawer open and body scrolling locked. | Drawer closure watched only pathname changes. | Close on navigation entries, including same-route selections. The 375px browser replay and renderer test passed. | Fixed |
| 21 | Client | Tab could reach navigation links while the mobile drawer was closed. | The drawer was translated offscreen and its links remained focusable. | Hide the drawer while closed. At 375 px, Tab skipped its links. | Fixed |
| 22 | Client | Opening the mobile drawer with the keyboard left focus behind its overlay. | The drawer lacked modal focus handling while the page remained interactive. | Move focus into the drawer, make the page behind it inert, and restore focus on close. Tab and Shift+Tab wrapped inside the drawer. Escape closed it and restored focus and scrolling in Edge. | Fixed |

The client originally lacked a runnable linter and regression suite. ESLint and focused tests were added for verification.

## Environment and startup

- Tested on Windows with Node 24.18.0, npm 11.16.0, Python 3.13.14 and local MongoDB. Server and staff use the same `MONGO_URI`. The blank client `VITE_API_URL` uses Vite's proxy.
- `npm ci` in both Node apps and pip installation into a fresh virtual environment succeeded. npm audits reported zero vulnerabilities and Python `pip check` reported no broken requirements. The client install warned about esbuild's unapproved postinstall script. The production build and browser tests passed with the installed binary.
- The API health check, Vite root and proxied API health check, and Streamlit health check returned HTTP 200 at ports 5000, 5173 and 8501. Startup logs had no application errors.
- `.env`, runtime files, dependencies and build output are ignored. Environment examples and Node lockfiles are tracked.

The seed ran twice initially and twice after fixes. The final clean-clone runs had matching counts and normalized attendance, marks, timetable, calendar and notice content, with no duplicate keys or broken references.

| Collection / summary | Count |
|---|---:|
| Students | 30 |
| Teachers | 5 |
| Admins | 1 |
| Subjects | 6 |
| Attendance records | 4,080 |
| Marks | 540 |
| Timetable slots | 96 |
| Calendar entries | 12 |
| Syllabuses | 6 |
| Circular/news/event items | 8 |
| Institutes | 1 |
| At-risk students | 6 |

The timetable contains all four batch/section combinations, six days and four periods. Attendance record counts depend on the weekday when reseeding because Sundays have no lectures. Today has no saved attendance in the canonical seed, so scheduled classes show NotMarked until a teacher saves them.

## Regression evidence

The main suites were rerun from a fresh local Windows clone at the final product commit, `bfafc45`. Commands and prerequisites are in the [README](README.md#seed-data-and-verification).

| Check | Result |
|---|---|
| Server `npm test` | 7 passed, 0 failed |
| Server `node verify-curl.js` | 140 actual curl requests passed across 12 groups |
| Client `npm test` | 35 passed, 0 failed |
| Client `npm run lint` | Exit 0, no lint errors or warnings |
| Client `npm run build` | Exit 0. Vite preview served the generated assets and proxied `/api/health` using the tracked default configuration. |
| Staff `python -m unittest test_data.py` | 4 passed |
| Staff `python verify.py` | Helpers, bcrypt logins, permissions, all nine role screens and logout passed |
| Staff `python verify_ui.py` | AppTest form submissions, validation, stale edits, CRUD/upserts, empty states and API propagation passed. Seeded database fingerprint unchanged. |
| Staff `python verify_propagation.py` | A teacher change reached student attendance and dashboard without duplicates. Original records were restored. The test used a runtime port override for the isolated API. |
| Cross-panel teacher attendance check | Two teacher form saves moved S001 from 55.9% to 56.6%. Both student API views and the Admin at-risk table agreed after each save. The second save kept the record count unchanged, and the original seed fingerprint was restored. |
| Student Edge navigation | All ten routes at 1440 × 900 and 375 × 812. No page horizontal overflow, invalid-value text, failed requests, warnings or errors in the normal-path browser replay. |
| Student Edge production-build recovery | Real Settings password change, login and restoration, real API stop and retry after restart, and token expiry against a clock-shifted API passed. Browser errors matched the five intentional HTTP rejections. |
| Staff desktop Edge | Both roles, all nine screens, both Plotly charts, wrong-password feedback and both logouts. No browser warnings or errors in the normal-path replay. |
| Cross-panel Edge contact check | A Streamlit institute edit reached the student's College Contact page through MongoDB and the API. The original record was restored. |

### Backend and security coverage

The curl suite tests login, me, dashboard, attendance, marks, timetable, syllabus, calendar, circulars, institute and change-password. It checks statuses and response shapes; missing, invalid, expired and forged tokens; wrong roles; malformed subjects and JSON; oversized bodies; wrong passwords; and empty collections.

Hostile student identifiers in query strings, request bodies and paths cannot select another student. Password hashes are absent from all inspected response bodies. Password checks include the wrong old password, successful change, next login and restoration to `demo123`. The allowed client origin passes CORS preflight, and an unrelated origin is not reflected as allowed.

### Business logic coverage

Independent MongoDB calculations matched both student API endpoints, the rendered Student dashboards in Edge, and the Streamlit Admin at-risk table.

| Student | Present | Absent | Counted total | Attendance | Subjects below 75% |
|---|---:|---:|---:|---:|---:|
| S001 | 76 | 59 | 135 | 56.3% | 6 |
| S002 | 72 | 62 | 134 | 53.7% | 5 |
| S003 | 74 | 61 | 135 | 54.8% | 6 |

The below-target counts were checked against the API, and S001's dashboard displayed six. Additional staff and API comparisons used S010 and S030 (122/134, 91.0%). The database-to-API check also verified 18 marks per student for S001, S002 and S003.

All panels use Present / (Present + Absent), excluding NotMarked and NoLecture. Empty attendance produces zero rather than NaN, without a false risk warning. Exact ratios determine the below-75% and at-risk rules. The seed has six at-risk students. Marks were independently checked against obtained/max. Date-boundary tests cover IST midnight, Saturday/Sunday, date-only records and the Monday–Saturday mapping.

### Student interaction coverage

Browser checks clicked Dashboard, Attendance, Marks, Timetable, Syllabus, Calendar, Circulars, Profile, Settings and College Contact at desktop and mobile widths. They exercised all three notice tabs, search including no results, calendar and marks filters, syllabus expansion, menu closure after navigation, and drawer-to-desktop resizing. Edge verified login rejection, logout with token removal, protected-route redirection, refresh persistence, and the full password-change cycle. An isolated API was stopped and restarted while Edge was open. Attendance showed an error and Retry recovered live data. A simulated server clock advance expired a normally issued token and confirmed that a 401 from Settings clears the session and returns to login.

Renderer/API tests additionally cover all eight resource-page empty states, pending loading, outage/retry, session bootstrap failure, successful/rejected Settings submissions, expired tokens, delayed 401 responses, attendance boundaries and midnight updates. They use controlled responses and clocks so boundary conditions are reproducible.

### Staff interaction coverage

Streamlit AppTest submitted the actual widgets and forms. Tests cover teacher/admin login rejection and logout, role menu isolation, attendance upserts with no duplicate student/subject/date keys, marks upserts and bounds, syllabus ownership and saves, admin timetable/calendar/circular add and delete, institute editing, required-field and conflict validation, six student-search fields and no results, batch metrics and charts, at-risk and empty states, and teachers with no assignments. Attendance and institute edits were verified through the student API against the same isolated database. Python bcrypt verified Node bcryptjs hashes. Desktop Edge additionally exercised the role menus and logouts, rendered all staff screens and charts, and verified the institute edit in the React contact page.

## Warnings and remaining limits

- The client install warned about esbuild's unapproved postinstall. Streamlit AppTest warned `missing ScriptRunContext` during bare-mode helper execution. Local MongoDB logged disabled access control, deprecated server parameters (including `sslMode`), and Windows socket connectivity warnings alongside client-disconnect messages. Its log had no error or fatal entries.
- The production recovery test intentionally produced two login 401s, a wrong-current-password 400, one Vite proxy connection refusal with a browser 500, and an expired-session 401. React development mode repeated the read during the outage test. Normal-path browser runs had no warnings or errors.
- Verification used a fresh clone on the same Windows machine with local MongoDB. MongoDB Atlas, other operating systems, deployment, physical phones, other browser engines and assistive technology were outside the exercised scope. Staff pixel-level layout was outside the visual pass.
- Student loading and empty views were checked with controlled renderer responses. Empty collections were also checked over HTTP. The final browser expiry check used a simulated server clock advance.
- Staff stale-form checks cover updates committed before submission. A competing write between the submit-time read and save can still race. Multi-record writes have no transactions. Edits from other panels appear after reload or revisit.
- Load, long-running soak and comprehensive security testing remain open. This local prototype stores student tokens in browser local storage and has no account recovery, rate limiting or audit trail.
