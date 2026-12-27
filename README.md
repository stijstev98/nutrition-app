# nutrition-app

Photograph a European nutrition label and read it as a US Nutrition Facts label.

- The camera takes the photo by itself once the picture is sharp and the required values are in view. This check runs on the phone.
- The server sends the photo to OpenAI (`gpt-6.1-terra`, medium reasoning) and gets the table back as structured data. The photo is not stored by this app.
- The app does the conversion itself, using the rounding rules and Daily Values in 21 CFR 101.9.
- Switch between the American label and a clean version of the European one, in English or any language on the package. Tap a line to see the math.
- Settings choose which lines get a warning or a checkmark. They are saved per device.

A dash on the US label means the European label does not list that value. It never means zero.

## Run it locally

Needs Node 22 or newer.

```sh
npm ci
cp .env.example .env   # fill in APP_PASSWORD and OPENAI_API_KEY
npm start              # http://localhost:3080
npm test
```

## Deploy behind Caddy

1. Point a (sub)domain at the server.
2. Clone the repository, copy `.env.example` to `.env` and fill it in. Run `chmod 600 .env`.
3. Start the app with `docker compose up -d --build`, or without Docker using `npm ci` and [deploy/nutrition.service](deploy/nutrition.service).
4. Add the block from [deploy/Caddyfile.example](deploy/Caddyfile.example) with your domain to your Caddyfile and reload Caddy.

If Caddy itself runs in Docker, `127.0.0.1` is the Caddy container. Put both containers on one Docker network and use `reverse_proxy nutrition:3080`.

To update: `git pull && docker compose up -d --build`.

## Good to know

- **Password:** checked on the server. A correct login sets a signed, HttpOnly cookie that lasts 400 days. Changing `APP_PASSWORD` logs every device out. After 8 wrong attempts an address has to wait 15 minutes.
- **Costs:** at most 100 scans a day, counted since the last restart. Change it with `MAX_SCANS_PER_DAY`.
- **Data:** one JSON file per label in the data folder, shared by everyone who has the password. Back up that folder to keep your history.
- **Layout:** `server/` holds the API, `public/js/facts.js` the US conversion, `public/js/marks.js` the warning thresholds, and `server/schema.js` the instructions and format for the model.
