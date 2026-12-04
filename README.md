# AFASSS — Abba Father Arts and Science Secondary School

Official school website **and** result management portal.

> **School:** ABBA FATHER ARTS AND SCIENCE SECONDARY SCHOOL
> **Address:** Mpama Egbu, Owerri, Imo State
> **Phone:** +2348036707649 · **Email:** afasss@gmail.com

---

## Running the portal

```bash
npm install
npm start          # http://localhost:3000
```

Requirements: **Node.js 22.5+**. Local development uses the built-in `node:sqlite`
driver; Vercel uses Supabase Postgres when a Postgres connection variable is configured.

Useful scripts:

| Command | Purpose |
| --- | --- |
| `npm start` | Start the portal on port 3000 (`PORT`/`HOST` env vars override) |
| `npm run dev` | Start with `--watch` for development |
| `npm run seed` | Reset the local SQLite database to its initial development state |

The local SQLite database lives in `data/afasss.db` (ignored by Git). The schema is
created automatically on first boot.

### Supabase / Vercel

Configure one of `POSTGRES_URL`, `POSTGRES_PRISMA_URL`, `POSTGRES_URL_NON_POOLING`, or
`DATABASE_URL` in the deployment environment. The app applies additive, idempotent
PostgreSQL schema migrations at startup. When the database has no users, configure
`INITIAL_SUPERADMIN_EMAIL` and a 12+ character `INITIAL_SUPERADMIN_PASSWORD`; the
production bootstrap creates only that SuperAdmin and the empty school catalogue.
It does not create the local demo accounts or reset an existing database.

Set `TEMP_PASSWORD_VAULT_KEY` to a base64-encoded random 32-byte key in production
and preview environments (generate one with
`node -p "require('node:crypto').randomBytes(32).toString('base64')"`). The Principal
and SuperAdmin can view encrypted-at-rest temporary passwords until an account owner
changes their password. Keep this key stable; changing it without re-encrypting the
vault makes saved passwords unreadable.

`npm run seed` is for local SQLite development only; it does not wipe a Postgres
database.

---

## Local development seed state (created automatically)

| Setting | Initial value |
| --- | --- |
| School | ABBA FATHER ARTS AND SCIENCE SECONDARY SCHOOL |
| Academic Session | **2026/2027** (Current / Active) |
| Current Term | **First Term** |
| Term Status | **Awaiting Result Upload** |
| Result Publication | **Not Published** |

The portal seeds empty apart from one clearly labelled test account per role and one
linked test student. It includes the 16-subject catalogue, four classes and their
class-subject links, but no teacher assignments, results, PINs, remarks, announcements,
admissions or contact messages. The 2026/2027 First Term is current and active with
result upload open and publication not started. The public sample result sheet uses
empty sample data.

## Local development test accounts

These credentials are for the local SQLite seed only. They are not created in a
production Supabase database and are hidden from the production login page.

| Role | Name | Email | Password |
| --- | --- | --- | --- |
| SuperAdmin | System SuperAdmin | `superadmin@afasss.ng` | `Admin@2026` |
| Principal | The Principal | `principal@afasss.ng` | `Principal@2026` |
| Teacher | Test Teacher | `teacher@afasss.ng` | `Teacher@2026` |
| Student | Test Student | `student@afasss.ng` | `Student@2026` |

**Result PINs are issued by the SuperAdmin only.** The test student has no seeded
results or PINs. A public sample of the official result sheet is available at
`/result/sample` (HTML) and `/result/sample.pdf`.

Student registration numbers use `AF/YY/NNN` (for example, `AF/26/001`) and are
sequenced separately for each year of entry.

### Account onboarding

Principals and SuperAdmins can register students and teachers. Student registration
numbers use `AF/YY/NNN`; teacher IDs use `TCH/YY/NNN`, sequenced by year. Sign-in
accepts either the user's email or school ID. When a portal account is created, the
system generates a copy-friendly temporary password and shows it once to the
registrar. The user must change it before accessing the portal. School IDs are never
used as passwords.

---

## Feature map

### Public website
`/` home · `/about` · `/academics` · `/admissions` (online application) · `/news` ·
`/contact` (enquiry form) · `/login` (portal sign-in)

### Result portal — role by role

**Student** (`/student`)
* Dashboard, published-results list, **Result History** grouped by academic session,
  result PINs, profile.
* **PIN gate:** a term's sheet opens only when the result is published **and** a valid
  PIN is supplied. The unlocked term is remembered in the session.
* The official sheet page offers **Print** (browser) and **Download PDF**.

**Teacher** (`/teacher`)
* Dashboard with upload-window status and entry progress.
* **Result entry** (`/teacher/results`): the current session/term is preselected;
  a closed or archived term cannot accept entries (server-side rejection *and*
  disabled inputs). 1st CA / 2nd CA / 3rd CA / Exam are validated against the
  configured maxima; total, grade and remark are computed automatically.
* **Submit to Principal** moves the term to *Awaiting Principal Review*.
* Read-only result previews and PDFs for the teacher's own classes only.

**Principal** (`/principal`)
* **Academic Session Management** (`/manage/sessions`): create sessions
  (2026/2027, 2027/2028 …), auto-create First/Second/Third Term, edit dates, open a
  session, set the current term, open/close term upload windows, close/reopen terms,
  close and archive sessions. Only one current session and one current term exist at
  any time. Closing warns about outstanding submissions, pending reviews and
  unpublished approved results, and **never deletes** records.
* **Result review & approval** (`/principal/results`) — approve or return results.
* **Principal's remarks** (`/principal/remark`) — one saved remark per student per
  term; class positions and averages are recomputed automatically.
* **Publication control** (`/manage/publication`) — approve, publish, unpublish per term;
  publication is blocked while results await review or while a student has no remark.
  Students still need a result PIN from the SuperAdmin to open published results.
* Students, classes, subjects and teacher assignments.

**SuperAdmin** (`/admin`) — user accounts, per-user record permissions, result PINs,
activity log, enquiries and applications. Teachers start without record-management
permissions; the SuperAdmin can grant them individually.

---

## Official result sheet

A single reusable template — `views/partials/result-sheet.ejs` — renders the official
**A4 portrait** report for every student, class, term and session:

1. **School header** — logo (top-left), school name, address
   (*Mpama Egbu, Owerri, Imo State.*), phone (+2348036707649), email (afasss@gmail.com).
2. **Student information** — name, registration number, class, term, session
   (read automatically from the student record and the selected result).
3. **Academic result table** — `# · Subject · 1st CA · 2nd CA · 3rd CA · Exam · Total ·
   Grade · Remark` with automatic totals and grades.
4. **Result summary** — total marks, overall average, subjects offered, class position,
   class average, Principal's general remark, date of publication, grading legend
   (A1 Excellent → F9 Fail) and signature areas (student, form master,
   Principal's signature, school stamp).

Printing uses `@page { size: A4 portrait }` and hides the sidebar, navigation, buttons and
toolbars; the PDF export (`src/routes/pdf.js`) draws the same sheet with PDFKit so the
online, printed and downloaded versions are visually identical.

Only results that have been **approved by the Principal**, **given a saved remark**,
**published for the term** and **unlocked with a valid result PIN** can be displayed.

---

## Tech notes

* Express + EJS server-rendered pages, hand-written CSS (`public/css/app.css`).
* SQLite for local development and Supabase PostgreSQL in production; scrypt password
  hashing and cookie sessions are stored in the selected database.
* Every privileged action is written to an audit log visible to the SuperAdmin.
