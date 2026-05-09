try {
  const status = rs.status()
  if (status.ok === 1) {
    print('Replica set already initialized')
  } else {
    rs.initiate({
      _id: 'rs0',
      members: [{ _id: 0, host: 'mongo:27017' }],
    })
    print('Replica set initiated')
  }
} catch (error) {
  rs.initiate({
    _id: 'rs0',
    members: [{ _id: 0, host: 'mongo:27017' }],
  })
  print('Replica set initiated after catch')
}
