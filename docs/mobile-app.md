# CampusGate mobile app (PWA)

CampusGate is an installable Progressive Web App. It runs from the same web deployment, so there is nothing separate to download.

## Install

- **Android (Chrome/Edge):** sign in, then tap **Install app** in the banner on the dashboard, or use the browser menu and choose **Install app**.
- **iPhone/iPad (Safari):** tap **Share**, then **Add to Home Screen**. Notifications on iPhone work only after the app is installed and opened from the home screen (iOS 16.4 or later).
- **Desktop (Chrome/Edge):** click **Install app** in the dashboard banner or the install icon in the address bar.

The banner is shown only after login, is hidden once the app is installed, and stays dismissed for 14 days after you close it.

## Offline behavior

The service worker serves a friendly `/offline` page when a page cannot load without a network. API calls and user data are never cached; the app always needs a connection for real data.

## Future steps (not implemented)

### Android Trusted Web Activity (Google Play)

1. Use Bubblewrap or PWABuilder to wrap the PWA.
2. Requires a custom domain you control (not a `*.vercel.app` URL) and a `/.well-known/assetlinks.json` file served from it with the app's signing certificate fingerprint.
3. Requires a Google Play developer account (one-time US$25).

### iOS via Capacitor (App Store)

1. Wrap the web app in a Capacitor shell.
2. Native push (APNs) must replace Web Push inside the shell, which needs backend support for device tokens.
3. Requires an Apple Developer account (US$99/year).