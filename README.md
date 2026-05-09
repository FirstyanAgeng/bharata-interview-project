# Stock Dashboard MERN

Dashboard stok barang sederhana dengan:

- Login admin dan operator
- CRUD barang
- CRUD user operator
- CRUD transaksi barang masuk / keluar
- Realtime update stok via Socket.IO
- Penandaan stok kurang dari 10
- Endpoint aman untuk race condition saat banyak user input bersamaan
- Docker Compose untuk backend, frontend, dan MongoDB replica set

## Default Login

- Admin: `admin` / `admin123`
- Operator: `operator` / `operator123`

## Struktur

- `backend/` = Express + Mongoose + Socket.IO
- `frontend/` = React + Vite + TypeScript
- `docker-compose.yml` = stack lokal dengan MongoDB replica set
- `docker/` = helper init replica set
- `k6/` = skenario load test transaksi

## Jalankan Lokal

### Backend

1. Salin `backend/.env.example` menjadi `backend/.env`
2. Isi `MONGO_URI` dan `JWT_SECRET`
3. Jalankan:

```bash
cd backend
npm install
npm start
```

### Frontend

1. Jalankan:

```bash
cd frontend
npm install
npm run dev
```

2. Jika backend bukan di `http://localhost:3001`, set `VITE_API_URL`

## Docker

```bash
docker compose up --build
```

- Frontend: `http://localhost:3000`
- Backend: `http://localhost:3001`
- MongoDB: `localhost:27017`

## k6 Test

File test transaksi ada di `k6/transaksi.js` untuk race test, dan `k6/transaksi-crud.js` untuk smoke test CRUD.

Jalankan:

```bash
k6 run k6/transaksi.js
```

## Deploy

- Frontend cocok untuk Vercel / Netlify.
- Backend cocok untuk Render / Railway / Fly.io / Heroku karena butuh Socket.IO dan MongoDB.
- Set `VITE_API_URL` di deployment frontend ke URL backend publik.

Jika mau, saya bisa lanjut bantu siapkan file deploy khusus untuk Vercel/Netlify/Render sesuai target yang kamu pilih.
