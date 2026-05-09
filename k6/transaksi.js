import http from 'k6/http'
import { check, sleep } from 'k6'

export const options = {
  vus: 20,
  duration: '30s',
  thresholds: {
    http_req_failed: ['rate<0.01'],
  },
}

const BASE_URL = __ENV.BASE_URL || 'http://localhost:3001'
const USERNAME = __ENV.USERNAME || 'admin'
const PASSWORD = __ENV.PASSWORD || 'admin123'

function login() {
  const response = http.post(
    `${BASE_URL}/api/auth/login`,
    JSON.stringify({ username: USERNAME, password: PASSWORD }),
    { headers: { 'Content-Type': 'application/json' } },
  )

  check(response, { 'login sukses': (r) => r.status === 200 })
  return response.json('token')
}

function createItem(token) {
  const suffix = `${Date.now()}-${Math.floor(Math.random() * 100000)}`
  const response = http.post(
    `${BASE_URL}/api/items`,
    JSON.stringify({
      nama: `Barang K6 ${suffix}`,
      kode: `K6-${suffix}`,
      stok: 1000,
      lokasi_rak: 'RACK-K6',
    }),
    {
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
    },
  )

  check(response, { 'item dibuat': (r) => r.status === 201 })
  return response.json('item')
}

export function setup() {
  const token = login()
  const item = createItem(token)
  return { token, itemId: item._id }
}

export default function (data) {
  const payload = JSON.stringify({
    id_barang: data.itemId,
    jumlah: 1,
    tipe_transaksi: 'barang keluar',
    tanggal: new Date().toISOString(),
    catatan: 'k6 race test',
  })

  const response = http.post(`${BASE_URL}/api/transactions`, payload, {
    headers: {
      Authorization: `Bearer ${data.token}`,
      'Content-Type': 'application/json',
    },
  })

  check(response, {
    'transaksi diterima atau ditolak aman': (r) => r.status === 201 || r.status === 409,
  })

  sleep(1)
}
