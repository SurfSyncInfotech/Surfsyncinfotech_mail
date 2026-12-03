Prepare this panel project for production hosting at https://mailapp.surfsyncinfotech.in. Do only the steps below, explain each change, and do not deploy anything or connect to any server.

1. Tell me the framework and version (React + Vite, Next.js, or other) and whether the super admin, company admin and webmail panels are one app or separate apps.

2. API address: every API call must use ONE setting, not hard-coded URLs.
   - Vite: VITE_API_URL in .env.production
   - Next.js: NEXT_PUBLIC_API_URL in .env.production
   Production value: https://apisyncmail.surfsyncinfotech.in
   Search the whole project for "localhost", "127.0.0.1", "http://" and any old API address, and list every place still using one.

3. Logins use "Authorization: Bearer <token>" only (no cookies, no credentials: "include").
   On any 401 response: clear the stored token and go to the login page.

4. Security check before building. List anything you find, do not print secret values:
   - No passwords, API keys, admin keys or tokens anywhere in the code or in .env.production.
   - Only public settings (the API URL) may be in env files that go into the build.
   - No console.log of tokens, passwords or full API responses.

5. Routing: if the app uses client-side routes (for example /admin/companies, /webmail/inbox), it needs a fallback to index.html on the server. Tell me which route paths exist.

6. Build for production:
   - Vite: npm ci, then npm run build  (output: dist/)
   - Next.js: tell me first if it uses server features (API routes, server components with data, middleware) or can be a static export.
   Fix all build errors. Do not silence TypeScript or lint errors by turning checks off.

7. Package the build output (not node_modules, not .env files, not source maps with secrets) into one file:
   - Vite: tar -czf mailapp-panels.tgz -C dist .
   Show me the file size and the list of top-level files inside it.

8. Finally give me a short report: framework, API setting name and value, route list, build command, package file name and size, and anything still unfinished in the panels.
