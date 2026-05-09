import http from 'k6/http'
import { check } from 'k6'

export const options = {
  vus: 1,
  iterations: 1,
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

export default function () {
  const token = login()

  const itemResponse = http.post(
    `${BASE_URL}/api/items`,
    JSON.stringify({
      nama: `K6 CRUD ${Date.now()}`,
      kode: `CRUD-${Date.now()}`,
      stok: 25,
      lokasi_rak: 'RACK-K6',
    }),
    {
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
    },
  )

  check(itemResponse, { 'item dibuat': (r) => r.status === 201 })
  const itemId = itemResponse.json('item')._id

  const createResponse = http.post(
    `${BASE_URL}/api/transactions`,
    JSON.stringify({
      id_barang: itemId,
      jumlah: 3,
      tipe_transaksi: 'barang masuk',
      tanggal: new Date().toISOString(),
      catatan: 'create via k6',
    }),
    {
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
    },
  )

  check(createResponse, { 'transaksi dibuat': (r) => r.status === 201 })
  const transactionId = createResponse.json('transaction')._id

  const readResponse = http.get(`${BASE_URL}/api/transactions`, {
    headers: { Authorization: `Bearer ${token}` },
  })
  check(readResponse, { 'transaksi terbaca': (r) => r.status === 200 })

  const updateResponse = http.put(
    `${BASE_URL}/api/transactions/${transactionId}`,
    JSON.stringify({
      id_barang: itemId,
      jumlah: 5,
      tipe_transaksi: 'barang masuk',
      tanggal: new Date().toISOString(),
      catatan: 'update via k6',
    }),
    {
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
    },
  )
  check(updateResponse, { 'transaksi diupdate': (r) => r.status === 200 })

  const deleteResponse = http.del(`${BASE_URL}/api/transactions/${transactionId}`, null, {
    headers: { Authorization: `Bearer ${token}` },
  })
  check(deleteResponse, { 'transaksi dihapus': (r) => r.status === 200 })
}
