# California state routes, ridden

A map and tracker of every California state route and U.S. Bicycle Route I've biked. A **Refresh from Strava** button pulls new bike rides, matches each GPS track to the Caltrans highway network and the U.S. Bicycle Route System, and colours in the 0.1-mile stretches I've covered.

- Site: GitHub Pages (static: `index.html`, `routes.json`, `ca.json`, `data/`)
- Sync: `.github/workflows/sync.yml` runs `scripts/sync.mjs` and then redeploys the site
- Only outdoor bike rides are synced (Ride, Gravel, MTB, E-bike, E-MTB, Velomobile, Handcycle). Virtual, trainer and manual activities are skipped, and so are rides that start and end outside the US.

## One-time setup

### 1. Turn on Pages
Settings → Pages → **Source: GitHub Actions**.

### 2. Make a Strava API app
1. Go to <https://www.strava.com/settings/api> and create an app. Any name works. Set **Authorization Callback Domain** to `localhost`.
2. Note the **Client ID** and **Client Secret**.

### 3. Get a Strava refresh token (with permission to read your activities)
1. Open this URL in your browser, with your Client ID filled in:
   ```
   https://www.strava.com/oauth/authorize?client_id=YOUR_CLIENT_ID&response_type=code&redirect_uri=http://localhost&approval_prompt=force&scope=read,activity:read_all
   ```
2. Click **Authorize**. The browser then goes to a `localhost` page that fails to load. That's expected. Copy the `code=` value from the address bar.
3. Exchange the code for a refresh token in a terminal (macOS, Linux or Windows 10+):
   ```
   curl -X POST https://www.strava.com/oauth/token -d client_id=YOUR_CLIENT_ID -d client_secret=YOUR_CLIENT_SECRET -d code=THE_CODE -d grant_type=authorization_code
   ```
   On Windows PowerShell, `curl` means something else. Use `curl.exe` in place of `curl`, or run:
   ```
   (Invoke-RestMethod -Method Post -Uri https://www.strava.com/oauth/token -Body @{client_id='YOUR_CLIENT_ID'; client_secret='YOUR_CLIENT_SECRET'; code='THE_CODE'; grant_type='authorization_code'}).refresh_token
   ```
   Copy `refresh_token` from the response.

### 4. Make a GitHub token
At <https://github.com/settings/personal-access-tokens/new>, create a **fine-grained token**:
- Repository access: **only this repository**
- Permissions: **Actions: read and write**, **Contents: read and write**, **Secrets: read and write**

The page uses this token for the Refresh button and for saving edits. The sync uses it to save Strava's refresh token when Strava rotates it.

### 5. Add repository secrets
Settings → Secrets and variables → Actions → **New repository secret**:

| Name | Value |
| --- | --- |
| `STRAVA_CLIENT_ID` | from step 2 |
| `STRAVA_CLIENT_SECRET` | from step 2 |
| `STRAVA_REFRESH_TOKEN` | from step 3 |
| `GH_PAT` | the token from step 4 |

### 6. Connect the page
Open the site, click **GitHub token**, paste the same token, and press **Save**. It's kept only in that browser's local storage. Then press **Refresh from Strava**.

## How syncing works
- Each run lists your activities since the last sync, queues the California bike rides, and downloads each one's GPS track.
- Strava limits how fast data can be read (roughly 100 requests per 15 minutes and 1,000 per day). The first sync of a long history waits between batches and can run for a few hours. It stops for the day at the daily limit. Press Refresh again later and it picks up where it left off; the page shows how many rides are still queued.
- A stretch counts as ridden when the track follows at least half of a 0.1-mile segment within 40 m, so crossing a highway doesn't count.
- Results land in `data/rides.json` (`hits` for state routes, `uhits` for US Bike Routes). Tiers, priorities and notes are in `data/meta.json` (state routes) and `data/usbr.json` (US Bike Routes). Rides removed from a route are listed there under `skip`. Whether a route is ridden, and how much, comes only from Strava; a route counts as complete at 98%. You can edit them from the page with a token, or by editing the file directly.

## Data
- `routes.json`: Caltrans State Highway Network (odometer layer, current alignment), for the 223 routes I track, cut into 0.1-mile segments. 216 are on the current network. 19, 42, 195, 209, 224, 225 and 480 are not.
- `usbr-routes.json`: U.S. Bicycle Routes from an OpenStreetMap export (approved USBRS relations: `network=ncn`, `cycle_network=US:US`), merged per route with direction pairs de-duplicated, cut into 0.2-mile segments. © OpenStreetMap contributors, ODbL.
- `us.json`: US outline and state lines from US Census via `us-atlas`.
- `ca.json`: California outline and county lines from US Census via `us-atlas`.
