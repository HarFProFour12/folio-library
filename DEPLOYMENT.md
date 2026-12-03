# Deploy Folio

## Free hosting choice

| Option | Relevant free-tier limits | Decision |
| --- | --- | --- |
| Render Web Service + Neon PostgreSQL | Render offers 750 instance hours per workspace per month, sleeps after 15 idle minutes and can take about a minute to restart. Neon offers 1 GB of storage and 100 compute-unit hours per project per month, with scale-to-zero. | Use this pairing for the Node API and durable PostgreSQL. Reduce idle consumption by closing the workspace when the desk is unattended. |
| Render Web Service + Render PostgreSQL | Free Render PostgreSQL expires after 30 days. | The expiry makes it unsuitable for the permanent catalogue. |
| Supabase Free | PostgreSQL, server functions and auth are available. The free database starts at 500 MB and inactive projects can pause after a week. | Viable with an adapted Deno API and provider authentication. |
| Vercel Hobby | Free for personal, non-commercial use, with function usage limits. | Team-operated use may fall outside its personal-use requirement. |

See the [Render free instance guide](https://render.com/docs/free), [Neon Free plan](https://neon.com/blog/neon-free-plan-1-gb-per-project), [Supabase pricing](https://supabase.com/pricing), and [Vercel Hobby terms](https://vercel.com/docs/plans/hobby). Free services have usage caps and can change their terms. Monitor both dashboards. Stored cover photos are the largest source of database growth.

GitHub Pages hosts only the static workspace and is free from a public repository. GitHub advises against handling passwords on Pages sites, so the Render origin hosts password entry and account credential administration. The Pages app exchanges a short-lived, single-use code for an API session using a verifier kept in the initiating browser tab. Inventory, loan records, credentials and database URLs must stay out of the public repository. GitHub Pages also restricts commercial hosting. [GitHub Pages limits](https://docs.github.com/en/pages/getting-started-with-github-pages/github-pages-limits)

## 1. Create PostgreSQL and bootstrap the administrator

1. Create one Neon Free project. Get the **direct** PostgreSQL URL. The Node API manages a small connection pool, and migrations and backups use the same direct endpoint. Keep the URLs private. Use the provider connection string with TLS and prefer certificate validation via `sslmode=verify-full`.
2. In a local checkout run `npm ci`, copy `.env.example` to `.env`, and set `DATABASE_URL` to the direct URL. Run `npm run migrate`. The migration command is safe to rerun and records each applied SQL file.
3. Run `npm run admin -- folio-admin` and store the generated password privately.

## 2. Deploy the Node API to Render

1. Push the project to a GitHub repository on the `main` branch. On Render, create a Blueprint from that repository or create a **Free Web Service** manually. Set the build command to `npm ci`, start command to `npm start`, Node to a supported 24.x version and health check to `/health`.
2. Configure `DATABASE_URL` to the direct Neon connection string. Configure `APP_URL` to the full GitHub Pages URL and include its final slash, for example `https://example.github.io/folio/`. Use `LIBRARY_TIME_ZONE` for the library's IANA time zone. The example uses `Europe/Athens`.
3. Wait for a healthy deployment and note the HTTPS Render service origin. Visit that origin in a browser and sign in. The service hosts a copy of the same workspace for same-origin sign-in, staff administration and iPhone installation. Render supplies `RENDER_EXTERNAL_URL` automatically.

## 3. Publish the GitHub Pages workspace

1. In the GitHub repository, select **Settings → Pages → Build and deployment → GitHub Actions**.
2. Under **Settings → Secrets and variables → Actions → Variables**, set `FOLIO_API_ORIGIN` to the HTTPS Render origin, for example `https://folio-library-api.onrender.com`. This value is public. It must omit API paths.
3. Run the **Deploy Folio to GitHub Pages** workflow from the Actions tab. It installs pinned OCR and barcode dependencies, copies the browser assets and deploys `frontend/`. Only the frontend artifact goes to Pages.
4. Open the published workspace, complete staff sign-in, and verify the dashboard loads. If the site URL differs from your initial estimate, update `APP_URL` on Render to the exact published URL.

## 4. Set up the library team

Sign in on the Render workspace as the initial administrator. Open **Staff** and add four librarians. Give each librarian their username and generated password privately. Test that accounts can see the same catalogue. As a final deployment check, have two staff attempt checkout of the same test copy and confirm only one succeeds, then return it and archive the test title.

For iPhone installation, open **Open the iPhone install version** from the Pages welcome screen. In Safari, use **Share → Add to Home Screen**, turn on **Open as Web App** if shown, then tap **Add**. The Render version keeps the entire sign-in navigation within the Home Screen app's origin. Camera access uses the browser's rear-camera photo picker. Recognizing cover text or barcodes takes place in the browser. Try a known label and cover on an actual iPhone before opening the desk to staff. [Apple installation steps](https://support.apple.com/guide/iphone/open-as-web-app-iphea86e5236/ios)

## Operational notes

- Staff sessions expire after 12 hours by default. Selecting **Keep me signed in on this device** saves a session in that browser for up to 30 days. Signing out while connected revokes that session in PostgreSQL. Disabling a staff account or resetting its password revokes its existing sessions.
- Each checkout locks the copy record and a partial unique index prevents multiple open loans. A database trigger updates availability in the same transaction as loan creation or return. Historical loans remain visible after archiving a title.
- Private API data is fetched with `no-store`. The service worker caches the static shell only. When offline, the page warns that displayed data may have changed and requires reconnection before committing any inventory or loan updates.
- Use [the backup procedure](BACKUPS.md) regularly. CSV files are for inventory and reporting.

## Optional AI cover identification

Use a Cloudflare account on **Workers Free** without paid Workers or AI Gateway credits. Under **My Profile → API Tokens**, use the Workers AI template or create a token with **Account → Workers AI → Read** for only that account. Put `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_WORKERS_AI_TOKEN` in the Render service's private environment variables. Never put the token in the Pages configuration or repository. [Cloudflare setup](https://developers.cloudflare.com/workers-ai/get-started/rest-api/) · [Free quota](https://developers.cloudflare.com/workers-ai/platform/pricing/)

Apply migrations before serving the API. Folio enables the button for signed-in staff when both settings are present. Cloudflare enforces its daily allowance. Folio estimates its own usage from the token counts Cloudflare reports and warns at about 80% of the free allowance. Usage from other apps on the same Cloudflare account can make the allowance run out sooner. OCR and manual entry remain available.

The AI action sends only the selected JPEG cover and a fixed instruction to Workers AI. It does not send book form values, staff information, or borrower records. Folio fills empty catalogue fields and may replace its own untouched OCR title. Staff review and save suggestions in the regular book form. [Cloudflare data usage](https://developers.cloudflare.com/workers-ai/platform/data-usage/)

Batch drafts are saved in the browser for the signed-in staff account. Use **Resume batch** on the same browser and site to reopen a draft. **Identify whole batch with AI** processes covers one at a time and pauses if Folio goes into the background, loses its connection, or reaches the AI limit. Use **Continue AI** when ready. Staff still review each suggested book before saving it. Apply the batch-save migration and deploy the API before publishing the updated Pages workspace.
