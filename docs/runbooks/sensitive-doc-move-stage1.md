> **SUPERSEDED 2026-12-15 - do not run.** Migration `20261216003000_ssn_documents_storage_lock.sql` locks these files where they
> already are (no copy, no move). This runbook and `scripts/ops/stage1-copy-sensitive-docs.mjs` are kept only as history.

# Moving Cheema packets and SS Card scans: Stage 1 (copy only), step by step

This is for running **one script on your own computer**. It copies 11 files into the locked storage area and checks every
copy. It **never deletes anything and never overwrites anything**, and it does not change how any document opens today.

Nothing in this stage can make a document disappear or stop opening. Every original stays exactly where it is.

## What you need

- The prerequisite pull request merged (it adds the backup table and lets the locked area hold files up to 25 MB). The dry
  run below tells you plainly if it is not ready yet.
- About 15 minutes, and a computer where you can open a terminal.
- The Supabase **service key** for the CRM project. It is very powerful, so follow step 4 exactly.

## Step 1. Install Node (once)

1. Go to <https://nodejs.org> and download the **LTS** version. Install it with the default choices.
2. Open a terminal (Mac: **Terminal**; Windows: **PowerShell**).
3. Type `node --version` and press Enter. It should print `v18` or higher (for example `v22.x.x`). If it does not, restart the
   terminal, and if that fails, reinstall.

## Step 2. Get the script

1. In GitHub, open the repository, then the file `scripts/ops/stage1-copy-sensitive-docs.mjs` (it is in `main` once the pull
   request is merged, or on the pull request's branch before that).
2. Click the **Download raw file** button (the icon with an arrow pointing down, top right of the file view).
3. Save it in an easy folder, for example **Downloads**. Do not edit it.
4. In the terminal, go to that folder. Mac: `cd ~/Downloads`. Windows: `cd $HOME\Downloads`.

The script needs nothing else installed. It does not read or write any file on your computer.

## Step 3. Find the service key

1. Sign in to the Supabase dashboard and open the **Sacramento Sc2** project (the CRM's database).
2. Go to **Project Settings**, then **API Keys**.
3. Open the **Legacy anon, service_role API keys** tab and next to **service_role** click **Reveal**, then **Copy**.
   (If your dashboard only shows the newer **Secret keys** tab, copy the default secret key instead. The script accepts both.)

Do not paste the key into chat, an email, a document, or a file. The next step puts it only where the script can read it.

## Step 4. Give the key to your terminal (it is hidden as you paste)

The key is kept only in this one terminal window. Closing the window removes it.

**Mac (the normal Terminal app):**

```
read -s "SUPABASE_SERVICE_ROLE_KEY?Paste the key, then press Enter: "; export SUPABASE_SERVICE_ROLE_KEY; echo
```

**Linux, or Git Bash on Windows:**

```
read -s -p "Paste the key, then press Enter: " SUPABASE_SERVICE_ROLE_KEY; export SUPABASE_SERVICE_ROLE_KEY; echo
```

**Windows PowerShell:**

```
$k = Read-Host "Paste the key, then press Enter" -AsSecureString
$env:SUPABASE_SERVICE_ROLE_KEY = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($k))
```

Nothing shows on screen while you paste. That is normal. Paste, press Enter.

## Step 5. Dry run (changes nothing)

```
node stage1-copy-sensitive-docs.mjs
```

(If you saved it with a different name, use that name.) This only **reads**. It prints, for each of the document rows: the
row id, the type (`cheema_packet` or `social_security_card`), the size, and what a real run would do. It prints no file
names and no file contents.

What good looks like:

- It says **DRY RUN** at the top and **Dry run finished. Nothing was written.** at the bottom.
- It lists 12 rows: 11 with a size, and 1 marked **file is in another (retired) project - skipped, not touched**.
- `Locked bucket: private=yes  size cap=26214400 bytes`.
- No line says `stop`.

If it says the backup table does not exist, or that a file is larger than the cap, the prerequisite pull request is not
merged yet. Stop there and tell Claude. **Paste the dry-run output back to Claude before going on.** It contains no secrets.

## Step 6. The real run (copies only)

Only after the dry run looked right and Claude has said go:

```
node stage1-copy-sensitive-docs.mjs --run
```

It handles one row at a time and prints one line per row: the row id, the type, whether the working copy matches, whether the
backup copy matches, and the sha256 fingerprint of each. It downloads the original and both copies to compare size and
fingerprint, which takes a few minutes for the larger files.

- At the end it says **Finished: 11 row(s) copied and verified, 1 skipped.**
- **Paste the whole output back to Claude.** It contains no secrets and no file names.

If it prints **STOPPED**: do not run it again on your own. Paste the output to Claude. Nothing was deleted or overwritten,
and rows above the failing one are finished and stay valid.

It is safe to run twice. A second run copies nothing new: it re-checks that everything is still in place and says
`(already there)`.

If `--run` says the copy call itself is not supported, Claude will tell you to add `--via-download` (same thing, slower, the
files pass through your computer).

## Step 7. Clean up

Close the terminal window, or run `unset SUPABASE_SERVICE_ROLE_KEY` (Mac/Linux) or `Remove-Item Env:SUPABASE_SERVICE_ROLE_KEY`
(Windows). The key was never written to a file, so there is nothing else to delete. You can delete the downloaded script.

## What happens next

Claude then builds the code for Stage 2 (a separate pull request you merge). Stage 3 is you opening each file on the real
screen. **Nothing is deleted until after you have done that and said GO in plain words.** The permanent backups under
`backup/` are never deleted by anything in this plan.

## What the script does, in one place

For each of the 11 rows: saves the row's current file link in the backup table; copies the file into the locked area as a
working copy and again as a permanent backup; downloads the original and both copies and compares size and sha256; only if
both match, adds the row that tells the CRM where the working copy is. It skips the row that points at the retired project.
It never deletes, never overwrites, never prints a file name, and never prints the key. If a file already sits at a
destination it is checked: identical means "already done", anything else stops the run and is left untouched.
