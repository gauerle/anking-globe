# AnKing Globe

An interactive 3D globe of the maintainers and illustrators behind the AnKing decks, showing where in the world they are.

Live at https://gauerle.github.io/anking-globe/

- **Frontend:** React, Vite and three.js, hosted on GitHub Pages
- **Backend:** an Express API on Firebase Functions (`functions/`), with Firestore and Storage
- **Admin:** "Manage members" lets approved Google accounts edit members and teams, get an embed code and export a poster

## Develop

```bash
npm install
npm run dev     # http://localhost:5173/anking-globe/
npm test
```

## Deploy

```bash
npm run deploy                                  # frontend to GitHub Pages
cd functions && npm install && npm run deploy   # API to Firebase
```

Embed with `?embed=true&group=<team id>` (add `&theme=dark` for the dark look).
