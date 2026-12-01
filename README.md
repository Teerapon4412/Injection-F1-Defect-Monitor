# Injection F1 Defect Monitor

Independent application for recording Defect, Loss time and Condition through LINE LIFF, storing entries in its own PostgreSQL database and pictures in its own Drive folder. Its admin dashboard has filters, history and Excel export. It does not connect to the First/Last Piece service or database.

## Setup

1. Create a separate **private GitHub repository**, **Render Web Service** (Node; build `npm ci`; start `npm start`) and **Render PostgreSQL** database. Set `DATABASE_URL` on the new service with the new database's internal URL. The table is created automatically.
2. Create a new LINE Login channel and LIFF app. Set the endpoint to the new Web Service URL; enable `openid` and `profile`. Set `LINE_CHANNEL_ID` and `LIFF_ID` from that channel and LIFF app. Share its LIFF URL in the group receiving the notifications. A card is sent to the group from which the LIFF app is opened.
3. Create a separate Google Drive folder and allow the OAuth Google account access to it. Configure OAuth client ID, secret, refresh token (scope `https://www.googleapis.com/auth/drive`) and the new folder ID.
4. Generate `ADMIN_TOKEN` using a password manager or `openssl rand -hex 32`. Add all variables in `.env.example` to the new Render service and deploy. Keep credentials in Render only; never add them to GitHub.
5. Submit a test record and photo from the LINE group. Open `/dashboard.html`, supply the admin token, and verify the record and Excel download.

`public/molds.json` is a snapshot of the Number Mold master. Changes to the mold list require updating this file; the new app never writes to the old sheet.

## Local validation

`npm ci && npm run check`

`npm start` listens on `PORT` or 3000. `/health` indicates the process is listening and does not check external services. Missing variables are logged by name only. The form caches incomplete submissions locally to retry photo uploads. The dashboard token stays in page memory, not local storage.
