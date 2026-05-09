const http = require('http')
const express = require('express')
const cors = require('cors')
const mongoose = require('mongoose')
const bcrypt = require('bcryptjs')
const jwt = require('jsonwebtoken')
const { Server } = require('socket.io')
require('dotenv').config()

const PORT = Number(process.env.PORT || 3001)
const MONGO_URI = process.env.MONGO_URI || 'mongodb://127.0.0.1:27017/stok_barang'
const JWT_SECRET = process.env.JWT_SECRET || 'dev-secret-change-me'
const DEFAULT_ADMIN_PASSWORD = process.env.DEFAULT_ADMIN_PASSWORD || 'admin123'
const DEFAULT_ADMIN_USERNAME = process.env.DEFAULT_ADMIN_USERNAME || 'admin'
const DEFAULT_OPERATOR_PASSWORD = process.env.DEFAULT_OPERATOR_PASSWORD || 'operator123'
const DEFAULT_OPERATOR_USERNAME = process.env.DEFAULT_OPERATOR_USERNAME || 'operator'
const CLIENT_ORIGIN = process.env.CLIENT_ORIGIN || '*'
const LOW_STOCK_THRESHOLD = Number(process.env.LOW_STOCK_THRESHOLD || 10)

const app = express()
const server = http.createServer(app)

const io = new Server(server, {
  cors: {
    origin: CLIENT_ORIGIN === '*' ? true : CLIENT_ORIGIN.split(',').map((v) => v.trim()),
    credentials: true,
  },
})

app.use(
  cors({
    origin: CLIENT_ORIGIN === '*' ? true : CLIENT_ORIGIN.split(',').map((v) => v.trim()),
    credentials: true,
  }),
)
app.use(express.json())

mongoose.set('strictQuery', true)

const userSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    username: { type: String, required: true, unique: true, trim: true, lowercase: true },
    passwordHash: { type: String, required: true, select: false },
    role: { type: String, enum: ['admin', 'operator'], required: true, default: 'operator' },
  },
  { timestamps: true },
)

const itemSchema = new mongoose.Schema(
  {
    nama: { type: String, required: true, trim: true },
    kode: { type: String, required: true, unique: true, trim: true, uppercase: true },
    stok: { type: Number, required: true, default: 0, min: 0 },
    lokasi_rak: { type: String, required: true, trim: true },
  },
  { timestamps: true },
)

const transactionSchema = new mongoose.Schema(
  {
    id_barang: { type: mongoose.Schema.Types.ObjectId, ref: 'Item', required: true },
    tanggal: { type: Date, required: true, default: Date.now },
    tipe_transaksi: {
      type: String,
      enum: ['barang masuk', 'barang keluar'],
      required: true,
    },
    id_user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    jumlah: { type: Number, required: true, min: 1, default: 1 },
    catatan: { type: String, default: '' },
    stok_sebelum: { type: Number, required: true, default: 0 },
    stok_sesudah: { type: Number, required: true, default: 0 },
  },
  { timestamps: true },
)

const User = mongoose.model('User', userSchema)
const Item = mongoose.model('Item', itemSchema)
const Transaction = mongoose.model('Transaction', transactionSchema)

function httpError(status, message) {
  const error = new Error(message)
  error.status = status
  return error
}

function asyncHandler(fn) {
  return (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next)
}

function sanitizeUser(user) {
  if (!user) return null
  return {
    _id: user._id,
    name: user.name,
    username: user.username,
    role: user.role,
    createdAt: user.createdAt,
    updatedAt: user.updatedAt,
  }
}

function signToken(user) {
  return jwt.sign(
    {
      sub: String(user._id),
      role: user.role,
      username: user.username,
    },
    JWT_SECRET,
    { expiresIn: '7d' },
  )
}

async function authenticate(req, _res, next) {
  const header = req.headers.authorization || ''
  const token = header.startsWith('Bearer ') ? header.slice(7) : null

  if (!token) {
    return next(httpError(401, 'Token login diperlukan'))
  }

  try {
    const payload = jwt.verify(token, JWT_SECRET)
    const user = await User.findById(payload.sub).select('+passwordHash')

    if (!user) {
      throw httpError(401, 'User tidak ditemukan')
    }

    req.user = sanitizeUser(user)
    req.user._id = String(user._id)
    next()
  } catch (error) {
    next(error.status ? error : httpError(401, 'Token tidak valid'))
  }
}

function authorize(...roles) {
  return (req, _res, next) => {
    if (!req.user) {
      return next(httpError(401, 'Belum login'))
    }

    if (!roles.includes(req.user.role)) {
      return next(httpError(403, 'Akses ditolak'))
    }

    next()
  }
}

async function emitInventoryChanged() {
  const [totalBarang, totalUser, totalTransaksi, lowStockItems] = await Promise.all([
    Item.countDocuments(),
    User.countDocuments(),
    Transaction.countDocuments(),
    Item.find({ stok: { $lt: LOW_STOCK_THRESHOLD } }).sort({ stok: 1, updatedAt: -1 }).lean(),
  ])

  io.emit('inventory:changed', {
    timestamp: new Date().toISOString(),
    stats: {
      totalBarang,
      totalUser,
      totalTransaksi,
      lowStock: lowStockItems.length,
    },
    lowStockItems,
  })
}

function applyStockEffect(stock, tx, direction = 1) {
  const multiplier = direction === 1 ? 1 : -1
  const quantity = Number(tx.jumlah)

  if (tx.tipe_transaksi === 'barang masuk') {
    return stock + quantity * multiplier
  }

  return stock - quantity * multiplier
}

async function ensureSeedData() {
  const adminExists = await User.findOne({ role: 'admin' })

  if (!adminExists) {
    const passwordHash = await bcrypt.hash(DEFAULT_ADMIN_PASSWORD, 12)

    await User.create({
      name: 'Administrator',
      username: DEFAULT_ADMIN_USERNAME.toLowerCase(),
      passwordHash,
      role: 'admin',
    })
  }

  const operatorExists = await User.findOne({ username: DEFAULT_OPERATOR_USERNAME.toLowerCase() })

  if (!operatorExists) {
    const passwordHash = await bcrypt.hash(DEFAULT_OPERATOR_PASSWORD, 12)

    await User.create({
      name: 'Operator',
      username: DEFAULT_OPERATOR_USERNAME.toLowerCase(),
      passwordHash,
      role: 'operator',
    })
  }
}

app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    service: 'stok-barang-api',
    time: new Date().toISOString(),
  })
})

app.post(
  '/api/auth/login',
  asyncHandler(async (req, res) => {
    const username = String(req.body.username || '').trim().toLowerCase()
    const password = String(req.body.password || '')

    if (!username || !password) {
      throw httpError(400, 'Username dan password wajib diisi')
    }

    const user = await User.findOne({ username }).select('+passwordHash')

    if (!user) {
      throw httpError(401, 'Username atau password salah')
    }

    const isMatch = await bcrypt.compare(password, user.passwordHash)

    if (!isMatch) {
      throw httpError(401, 'Username atau password salah')
    }

    const token = signToken(user)
    res.json({
      token,
      user: sanitizeUser(user),
    })
  }),
)

app.get(
  '/api/auth/me',
  authenticate,
  asyncHandler(async (req, res) => {
    res.json({ user: req.user })
  }),
)

app.get(
  '/api/dashboard',
  authenticate,
  authorize('admin', 'operator'),
  asyncHandler(async (_req, res) => {
    const [totalBarang, totalUser, totalTransaksi, lowStockItems, recentTransactions] =
      await Promise.all([
        Item.countDocuments(),
        User.countDocuments(),
        Transaction.countDocuments(),
        Item.find({ stok: { $lt: LOW_STOCK_THRESHOLD } }).sort({ stok: 1, updatedAt: -1 }).lean(),
        Transaction.find()
          .sort({ tanggal: -1, createdAt: -1 })
          .limit(6)
          .populate('id_barang', 'nama kode stok lokasi_rak')
          .populate('id_user', 'name username role')
          .lean(),
      ])

    res.json({
      stats: {
        totalBarang,
        totalUser,
        totalTransaksi,
        lowStock: lowStockItems.length,
      },
      lowStockItems,
      recentTransactions,
    })
  }),
)

app.get(
  '/api/items',
  authenticate,
  authorize('admin', 'operator'),
  asyncHandler(async (req, res) => {
    const search = String(req.query.search || '').trim()
    const query = search
      ? {
          $or: [
            { nama: { $regex: search, $options: 'i' } },
            { kode: { $regex: search, $options: 'i' } },
            { lokasi_rak: { $regex: search, $options: 'i' } },
          ],
        }
      : {}

    const items = await Item.find(query).sort({ stok: 1, nama: 1 }).lean()
    res.json({ items })
  }),
)

app.post(
  '/api/items',
  authenticate,
  authorize('admin', 'operator'),
  asyncHandler(async (req, res) => {
    const payload = {
      nama: String(req.body.nama || '').trim(),
      kode: String(req.body.kode || '').trim().toUpperCase(),
      stok: Number(req.body.stok ?? 0),
      lokasi_rak: String(req.body.lokasi_rak || '').trim(),
    }

    if (!payload.nama || !payload.kode || !payload.lokasi_rak || Number.isNaN(payload.stok)) {
      throw httpError(400, 'Nama, kode, stok, dan lokasi rak wajib diisi')
    }

    const item = await Item.create(payload)
    await emitInventoryChanged()

    res.status(201).json({ item })
  }),
)

app.put(
  '/api/items/:id',
  authenticate,
  authorize('admin', 'operator'),
  asyncHandler(async (req, res) => {
    const payload = {
      nama: String(req.body.nama || '').trim(),
      kode: String(req.body.kode || '').trim().toUpperCase(),
      stok: Number(req.body.stok ?? 0),
      lokasi_rak: String(req.body.lokasi_rak || '').trim(),
    }

    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      throw httpError(400, 'ID barang tidak valid')
    }

    const item = await Item.findById(req.params.id)

    if (!item) {
      throw httpError(404, 'Barang tidak ditemukan')
    }

    if (!payload.nama || !payload.kode || !payload.lokasi_rak || Number.isNaN(payload.stok)) {
      throw httpError(400, 'Nama, kode, stok, dan lokasi rak wajib diisi')
    }

    item.nama = payload.nama
    item.kode = payload.kode
    item.stok = Math.max(0, payload.stok)
    item.lokasi_rak = payload.lokasi_rak
    await item.save()

    await emitInventoryChanged()
    res.json({ item })
  }),
)

app.delete(
  '/api/items/:id',
  authenticate,
  authorize('admin', 'operator'),
  asyncHandler(async (req, res) => {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      throw httpError(400, 'ID barang tidak valid')
    }

    const deleted = await Item.findByIdAndDelete(req.params.id)

    if (!deleted) {
      throw httpError(404, 'Barang tidak ditemukan')
    }

    await emitInventoryChanged()
    res.json({ message: 'Barang dihapus' })
  }),
)

app.get(
  '/api/users',
  authenticate,
  authorize('admin'),
  asyncHandler(async (_req, res) => {
    const users = await User.find().sort({ createdAt: -1 }).lean()
    res.json({
      users: users.map((user) => sanitizeUser(user)),
    })
  }),
)

app.post(
  '/api/users',
  authenticate,
  authorize('admin'),
  asyncHandler(async (req, res) => {
    const name = String(req.body.name || '').trim()
    const username = String(req.body.username || '').trim().toLowerCase()
    const password = String(req.body.password || '')
    const role = req.body.role === 'admin' ? 'admin' : 'operator'

    if (!name || !username || !password) {
      throw httpError(400, 'Nama, username, dan password wajib diisi')
    }

    const exists = await User.findOne({ username })

    if (exists) {
      throw httpError(409, 'Username sudah dipakai')
    }

    const passwordHash = await bcrypt.hash(password, 12)
    const user = await User.create({ name, username, passwordHash, role })

    await emitInventoryChanged()
    res.status(201).json({ user: sanitizeUser(user) })
  }),
)

app.put(
  '/api/users/:id',
  authenticate,
  authorize('admin'),
  asyncHandler(async (req, res) => {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      throw httpError(400, 'ID user tidak valid')
    }

    const user = await User.findById(req.params.id)

    if (!user) {
      throw httpError(404, 'User tidak ditemukan')
    }

    if (req.body.name !== undefined) {
      user.name = String(req.body.name || '').trim()
    }

    if (req.body.username !== undefined) {
      const username = String(req.body.username || '').trim().toLowerCase()
      const exists = await User.findOne({ username, _id: { $ne: user._id } })

      if (exists) {
        throw httpError(409, 'Username sudah dipakai')
      }

      user.username = username
    }

    if (req.body.password) {
      user.passwordHash = await bcrypt.hash(String(req.body.password), 12)
    }

    if (req.body.role) {
      user.role = req.body.role === 'admin' ? 'admin' : 'operator'
    }

    if (!user.name || !user.username) {
      throw httpError(400, 'Nama dan username wajib diisi')
    }

    await user.save()
    await emitInventoryChanged()

    res.json({ user: sanitizeUser(user) })
  }),
)

app.delete(
  '/api/users/:id',
  authenticate,
  authorize('admin'),
  asyncHandler(async (req, res) => {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      throw httpError(400, 'ID user tidak valid')
    }

    if (String(req.params.id) === String(req.user._id)) {
      throw httpError(400, 'Tidak bisa menghapus akun sendiri')
    }

    const deleted = await User.findByIdAndDelete(req.params.id)

    if (!deleted) {
      throw httpError(404, 'User tidak ditemukan')
    }

    await emitInventoryChanged()
    res.json({ message: 'User dihapus' })
  }),
)

async function validateAndComputeTransactionEffects(session, nextTransaction, existingTransaction = null) {
  const nextJumlah = Number(nextTransaction.jumlah || 1)

  if (!nextTransaction.id_barang || !mongoose.Types.ObjectId.isValid(nextTransaction.id_barang)) {
    throw httpError(400, 'ID barang tidak valid')
  }

  if (!mongoose.Types.ObjectId.isValid(nextTransaction.id_user)) {
    throw httpError(400, 'ID user tidak valid')
  }

  if (!['barang masuk', 'barang keluar'].includes(nextTransaction.tipe_transaksi)) {
    throw httpError(400, 'Tipe transaksi tidak valid')
  }

  if (!Number.isInteger(nextJumlah) || nextJumlah <= 0) {
    throw httpError(400, 'Jumlah harus bilangan bulat positif')
  }

  const itemIds = new Set([String(nextTransaction.id_barang)])
  if (existingTransaction?.id_barang) {
    itemIds.add(String(existingTransaction.id_barang))
  }

  const items = await Item.find({ _id: { $in: Array.from(itemIds) } }).session(session)
  const itemMap = new Map(items.map((item) => [String(item._id), item]))

  const nextItem = itemMap.get(String(nextTransaction.id_barang))
  if (!nextItem) {
    throw httpError(404, 'Barang transaksi tidak ditemukan')
  }

  if (!existingTransaction) {
    const before = nextItem.stok
    const after = applyStockEffect(before, { ...nextTransaction, jumlah: nextJumlah }, 1)

    if (after < 0) {
      throw httpError(409, 'Stok tidak cukup untuk transaksi keluar')
    }

    return {
      itemChanges: [{ item: nextItem, before, after }],
      stokSebelum: before,
      stokSesudah: after,
      jumlah: nextJumlah,
    }
  }

  const oldItem = itemMap.get(String(existingTransaction.id_barang))
  if (!oldItem) {
    throw httpError(404, 'Barang transaksi lama tidak ditemukan')
  }

  const reversedOldStock = applyStockEffect(oldItem.stok, existingTransaction, -1)
  if (reversedOldStock < 0) {
    throw httpError(409, 'Rollback transaksi lama membuat stok negatif')
  }

  if (String(existingTransaction.id_barang) === String(nextTransaction.id_barang)) {
    const nextAfter = applyStockEffect(
      reversedOldStock,
      { ...nextTransaction, jumlah: nextJumlah },
      1,
    )

    if (nextAfter < 0) {
      throw httpError(409, 'Stok tidak cukup untuk transaksi baru')
    }

    return {
      itemChanges: [{ item: oldItem, before: oldItem.stok, after: nextAfter }],
      stokSebelum: reversedOldStock,
      stokSesudah: nextAfter,
      jumlah: nextJumlah,
    }
  }

  const nextBefore = nextItem.stok
  const nextAfter = applyStockEffect(nextBefore, { ...nextTransaction, jumlah: nextJumlah }, 1)

  if (nextAfter < 0) {
    throw httpError(409, 'Stok tidak cukup untuk transaksi baru')
  }

  return {
    itemChanges: [
      { item: oldItem, before: oldItem.stok, after: reversedOldStock },
      { item: nextItem, before: nextBefore, after: nextAfter },
    ],
    stokSebelum: nextBefore,
    stokSesudah: nextAfter,
    jumlah: nextJumlah,
  }
}

app.get(
  '/api/transactions',
  authenticate,
  authorize('admin', 'operator'),
  asyncHandler(async (req, res) => {
    const limit = Math.min(Number(req.query.limit || 50), 200)
    const transactions = await Transaction.find()
      .sort({ tanggal: -1, createdAt: -1 })
      .limit(Number.isFinite(limit) ? limit : 50)
      .populate('id_barang', 'nama kode stok lokasi_rak')
      .populate('id_user', 'name username role')
      .lean()

    res.json({ transactions })
  }),
)

app.post(
  '/api/transactions',
  authenticate,
  authorize('admin', 'operator'),
  asyncHandler(async (req, res) => {
    const session = await mongoose.startSession()

    try {
      let createdTransaction = null
      await session.withTransaction(async () => {
        const tanggal = req.body.tanggal ? new Date(req.body.tanggal) : new Date()
        if (Number.isNaN(tanggal.getTime())) {
          throw httpError(400, 'Tanggal transaksi tidak valid')
        }

        const transactionInput = {
          id_barang: req.body.id_barang,
          id_user: req.user._id,
          tipe_transaksi: req.body.tipe_transaksi,
          jumlah: req.body.jumlah,
          tanggal,
          catatan: String(req.body.catatan || '').trim(),
        }

        const result = await validateAndComputeTransactionEffects(session, transactionInput)
        const itemChange = result.itemChanges[0]
        itemChange.item.stok = itemChange.after
        await itemChange.item.save({ session })

        createdTransaction = await Transaction.create(
          [
            {
              id_barang: transactionInput.id_barang,
              id_user: transactionInput.id_user,
              tipe_transaksi: transactionInput.tipe_transaksi,
              jumlah: result.jumlah,
              tanggal: transactionInput.tanggal,
              catatan: transactionInput.catatan,
              stok_sebelum: result.stokSebelum,
              stok_sesudah: result.stokSesudah,
            },
          ],
          { session },
        )
      })

      await emitInventoryChanged()
      res.status(201).json({ transaction: createdTransaction?.[0] || null })
    } finally {
      await session.endSession()
    }
  }),
)

app.put(
  '/api/transactions/:id',
  authenticate,
  authorize('admin', 'operator'),
  asyncHandler(async (req, res) => {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      throw httpError(400, 'ID transaksi tidak valid')
    }

    const session = await mongoose.startSession()

    try {
      let updatedTransaction = null

      await session.withTransaction(async () => {
        const existing = await Transaction.findById(req.params.id).session(session)
        if (!existing) {
          throw httpError(404, 'Transaksi tidak ditemukan')
        }

        const tanggal = req.body.tanggal ? new Date(req.body.tanggal) : existing.tanggal
        if (Number.isNaN(tanggal.getTime())) {
          throw httpError(400, 'Tanggal transaksi tidak valid')
        }

        const nextTransaction = {
          id_barang: req.body.id_barang || String(existing.id_barang),
          id_user: req.user._id,
          tipe_transaksi: req.body.tipe_transaksi || existing.tipe_transaksi,
          jumlah: req.body.jumlah ?? existing.jumlah,
          tanggal,
          catatan:
            req.body.catatan !== undefined ? String(req.body.catatan || '').trim() : existing.catatan,
        }

        const result = await validateAndComputeTransactionEffects(session, nextTransaction, existing)

        for (const change of result.itemChanges) {
          change.item.stok = change.after
          await change.item.save({ session })
        }

        existing.id_barang = nextTransaction.id_barang
        existing.id_user = nextTransaction.id_user
        existing.tipe_transaksi = nextTransaction.tipe_transaksi
        existing.jumlah = result.jumlah
        existing.tanggal = nextTransaction.tanggal
        existing.catatan = nextTransaction.catatan
        existing.stok_sebelum = result.stokSebelum
        existing.stok_sesudah = result.stokSesudah
        await existing.save({ session })
        updatedTransaction = existing
      })

      await emitInventoryChanged()
      res.json({ transaction: updatedTransaction })
    } finally {
      await session.endSession()
    }
  }),
)

app.delete(
  '/api/transactions/:id',
  authenticate,
  authorize('admin', 'operator'),
  asyncHandler(async (req, res) => {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) {
      throw httpError(400, 'ID transaksi tidak valid')
    }

    const session = await mongoose.startSession()

    try {
      let removed = null
      await session.withTransaction(async () => {
        const transaction = await Transaction.findById(req.params.id).session(session)
        if (!transaction) {
          throw httpError(404, 'Transaksi tidak ditemukan')
        }

        const item = await Item.findById(transaction.id_barang).session(session)
        if (!item) {
          throw httpError(404, 'Barang transaksi sudah dihapus')
        }

        const reverted = applyStockEffect(item.stok, transaction, -1)
        if (reverted < 0) {
          throw httpError(409, 'Rollback transaksi akan membuat stok negatif')
        }

        item.stok = reverted
        await item.save({ session })
        removed = await Transaction.findByIdAndDelete(transaction._id).session(session)
      })

      await emitInventoryChanged()
      res.json({ message: 'Transaksi dihapus', transaction: removed })
    } finally {
      await session.endSession()
    }
  }),
)

app.use((req, _res, next) => {
  next(httpError(404, 'Endpoint tidak ditemukan'))
})

app.use((err, _req, res, _next) => {
  const status = err.status || 500
  res.status(status).json({
    error: err.message || 'Terjadi kesalahan server',
  })
})

async function main() {
  let lastError = null

  for (let attempt = 1; attempt <= 20; attempt += 1) {
    try {
      await mongoose.connect(MONGO_URI)
      lastError = null
      break
    } catch (error) {
      lastError = error
      console.warn(`Mongo connect attempt ${attempt} failed, retrying...`)
      await new Promise((resolve) => setTimeout(resolve, 2000))
    }
  }

  if (lastError) {
    throw lastError
  }

  await ensureSeedData()

  io.use((socket, next) => {
    try {
      const token =
        socket.handshake.auth?.token ||
        socket.handshake.query?.token ||
        socket.handshake.headers?.authorization?.replace(/^Bearer\s+/i, '')

      if (!token) {
        return next(new Error('Unauthorized'))
      }

      const payload = jwt.verify(token, JWT_SECRET)
      socket.data.user = payload
      return next()
    } catch (_error) {
      return next(new Error('Unauthorized'))
    }
  })

  io.on('connection', (socket) => {
    socket.emit('inventory:connected', {
      ok: true,
      user: socket.data.user,
    })
  })

  server.listen(PORT, () => {
    console.log(`API ready on http://localhost:${PORT}`)
  })
}

main().catch((error) => {
  console.error('Failed to start server:', error)
  process.exit(1)
})
