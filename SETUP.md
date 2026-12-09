# Putting the backtester online (step 2: accounts and saving)

About 15 minutes. You need the Supabase project you created and your GitHub account.

## 1. Set up the database (once)

1. In Supabase, open **SQL Editor → New query**.
2. Paste the whole of `setup.sql` and click **Run**. Supabase warns about "destructive operations";
   that is expected (the script only replaces its own rules so it can be re-run) — click **Run query**.
   You should see "Success. No rows returned".
   **Already ran an earlier version?** Run this new one again: it adds the function behind
   "Delete my account" and the home page's folders (a `folders` table and a `folder_id` on
   strategies and price files), and leaves your data alone. Until it has been run, the home page
   still works but hides the New folder buttons for signed-in users.
   **December 2026 update:** run it again to switch on the per-account storage limit (100 MB of
   CSVs each; change the number in `storage_quota_bytes()` and re-run to adjust). Until then the
   home page's storage meter adds up file sizes itself, but the database does not enforce the limit.
   It creates the tables for strategies, price files and saved results, the private file storage,
   and the rules that let each user see only their own data. Running it again is harmless.

## 2. Tell Supabase where the site lives

The site will be at **https://tradecaffeine.com/backtester/** (step 3 sets that up).

1. **Authentication → URL Configuration**
   - Site URL: `https://tradecaffeine.com/backtester/`
   - Redirect URLs: add `https://tradecaffeine.com/backtester/` and `https://tradecaffeine.com/**`
     (sign-up from the landing page also sends people back to `/backtester/`).
   Confirmation and password-reset emails link back to this address.
2. **Authentication → Sign In / Providers → Email**: leave **Confirm email** on.
   Optionally set the minimum password length to 8 to match the sign-up form.
3. Before opening the site to the public, set up your own email sender under
   **Authentication → Emails → SMTP Settings** (for example Resend or Postmark).
   Supabase's built-in sender is rate-limited and meant for testing, so sign-up emails
   would stop arriving once more than a few people sign up.

## 3. Publish the site on GitHub Pages

1. On GitHub, create a new **public** repository named `backtester`.
2. Click **Add file → Upload files** and upload everything in the `site` folder of the zip:
   `index.html`, `app.js`, `engine.js`, `store.js`, `config.js`, `legal.css`, `terms.html`,
   `privacy.html`, `sample_simulated_EURUSD_15m.csv`. Commit.
   (If you uploaded the earlier version, also delete `sample_eurusd_1h.csv` from the repository.)
3. **Settings → Pages**: Source = *Deploy from a branch*, Branch = `main`, folder `/ (root)`. Save.
4. After a minute or two the site is live at https://tradecaffeine.com/backtester/.
   The custom domain is set on the `Bentlysk.github.io` repository (its `CNAME` file holds
   `tradecaffeine.com`), and project sites like this one inherit it, so this repository needs no CNAME.

## 4. Check it end to end

1. Open the site and click **Sign in → Create an account**. Confirm the email, then sign in.
2. Upload a CSV: the file appears in the picker next to *Upload CSV* (saved to your account).
3. Save a strategy (left panel, *Your strategies*) and click **Save result**.
4. Open the site on your phone or another browser, sign in, and check all three are there.
5. Try account deletion with a throwaway account: click your email address at the top → **Delete my account**,
   enter the password. The account, its files and its saved items should all disappear
   (you can check under **Authentication → Users** and **Storage → datasets**).

## Good to know

- `config.js` holds your project URL and *publishable* key. Both are meant to be public.
  Never put the **secret / service_role** key in the site.
- Limits per account (set in `setup.sql`): 200 strategies, 50 price files, 500 saved results,
  300 folders, 50 MB per file. Change the numbers in the script and run it again if you need more.
- The built-in sample is **simulated** prices (generated, not real market data), so there is nothing
  licensed to redistribute. It is labelled as simulated in the app.
- `terms.html` and `privacy.html` are drafts written for this app as it works today. Read them, change
  anything that does not match how you will run it (especially refunds once you charge), and ideally
  have a lawyer review them before you take payments. Update the payment-provider row in the privacy
  policy when you choose one.
- Accounts do not work in the Claude preview of the app, because that viewer blocks outside
  connections. They work on the hosted site.
