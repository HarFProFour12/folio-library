# Folio Library

Folio is a mobile-first catalogue and circulation desk for a small physical library. It uses vanilla HTML, CSS and JavaScript, a Node.js HTTP API, and PostgreSQL. Staff share the same inventory from separate accounts.

## Run locally

Install Node.js 22 or later and PostgreSQL. Create an empty database and a login for Folio. For an isolated local PostgreSQL instance, run these commands as a PostgreSQL administrator and choose a local password when prompted:

```sh
createuser --login --pwprompt folio
createdb --owner=folio folio
```

From the project root:

```sh
npm ci
cp .env.example .env
```

Edit `.env` and set `DATABASE_URL`. Percent-encode reserved URL characters in the password. Then run:

```sh
npm run migrate
npm run admin -- folio-admin
npm run dev
```

Open <http://localhost:3000/> and sign in using the generated admin password. Save it in a password manager. In **Staff**, create four librarian accounts for a total of five staff accounts and share the generated passwords privately. An administrator can reset another staff member's password or disable the account. Lost access to the only administrator account can be recovered by creating a new administrator via the command above, then disabling the old account.

## Daily use

Use **Ελληνικά** or **English** on the welcome screen, sign-in page or workspace header to switch the interface language. Folio remembers your choice in that browser.

- **Overview** counts active physical copies and shows recent catalogue and loan activity. An overdue loan is open and has a due date earlier than today in the library's configured time zone.
- **Catalogue** searches title, author and internal copy code. Filter by shelf, availability or archive state. Open a title to view the cover and manage individual copies. Archiving requires all copies to be returned first.
- **Add book** supports manual entry and browser OCR in English, Greek or both. The librarian reviews the suggested title and completes the required fields. The first save creates one copy. A case-insensitive match to a single active title adds another physical copy. If more than one active record matches, Folio asks which title to use. Uploaded covers are resized locally before saving.
- **Borrow and Return** accept a typed code or a photo of a barcode containing the exact internal code, such as `B0001`. For new labels, use Code 128 or QR and print the code as text underneath. Checkout also supports title and author search. Returns use the server timestamp.
- **History** filters by borrower, checkout date range and overdue status. Use **Loans CSV** or the catalogue's **Inventory CSV** to export records. Inventory CSV includes archived copies.
- Signed-in views refresh about every 20 seconds while visible. Checkout and return require a confirmed server response. If the connection drops mid-request, reopen the copy to verify what happened before retrying.

## Verification

`test/integration.test.js` uses a real PostgreSQL database. Set `TEST_DATABASE_URL` to an **empty disposable** database, separate from the library database. It runs migrations and writes test records.

```sh
TEST_DATABASE_URL='postgresql://folio:dev-password@localhost:5432/folio_test' npm test
```

The test creates five staff sessions and races checkouts and returns for one copy. It also covers session exchange and replay, role checks, duplicate titles, concurrent edits, archive rules, history, CSV and account deactivation.

## Deploy and maintain

- [Free-tier deployment and iPhone installation](DEPLOYMENT.md)
- [PostgreSQL backup and restore](BACKUPS.md)
- [Initial PostgreSQL migration](database/migrations/001_initial.sql)
