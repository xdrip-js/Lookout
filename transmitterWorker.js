const Debug = require('debug');

const log = Debug('transmitterWorker:log');
/* eslint-disable-next-line no-unused-vars */
const error = Debug('transmitterWorker:error');
/* eslint-disable-next-line no-unused-vars */
const debug = Debug('transmitterWorker:debug');

const Transmitter = require('xdrip-js');

function startTransmitterWorker({
  id,
  key,
  macAddress,
  displayType,
  sensorAddress,
  send,
  onMessage,
  autoStart = true,
}) {
  const getMessages = () => new Promise((resolve) => {
    const handler = (messages) => {
      // The in-process channel delivers the getMessages request on the same
      // emitter that carries the reply. Ignore that echo and wait for the array.
      if (!Array.isArray(messages)) {
        return;
      }
      onMessage.removeListener('message', handler);
      resolve(messages);
    };
    onMessage.on('message', handler);
    send({ msg: 'getMessages' });
  });

  log(`kicking off using ${displayType} Bluetooth channel`);

  const transmitter = new Transmitter(id, getMessages, key, macAddress, {
    displayType,
    sensorAddress,
    // no saved key => next connection is a first G7 pairing; pre-warm the crypto
    warmUp: !key,
    // false keeps this object alive so the caller can start() each wake window
    autoStart,
  });

  const forward = (msg) => (data) => send({ msg, data });

  transmitter.on('glucose', forward('glucose'));
  transmitter.on('messageProcessed', forward('messageProcessed'));
  transmitter.on('calibrationData', forward('calibrationData'));
  transmitter.on('batteryStatus', forward('batteryStatus'));
  transmitter.on('version', forward('version'));
  transmitter.on('sawTransmitter', forward('sawTransmitter'));
  transmitter.on('backfillData', forward('backfillData'));
  transmitter.on('sensorKey', forward('sensorKey'));
  transmitter.on('disconnect', () => send({ msg: 'disconnect' }));

  return transmitter;
}

// Child-process entry point
if (require.main === module) {
  const id = process.argv[2];

  let key = process.argv[3]?.trim() || null;
  if (key?.length === 0) {
    key = null;
  }

  const macAddress = process.argv[4]?.trim() || null;

  // G7 sensor slot (1 medical, 2 phone, 3 watch), chosen by transmitterIO
  const displayType = parseInt(process.argv[5], 10) || null;

  // Only connect to this sensor address, if given (never pair with other people's sensors nearby)
  const sensorAddress = process.argv[6]?.trim() || null;

  startTransmitterWorker({
    id,
    key,
    macAddress,
    displayType,
    sensorAddress,
    send: (m) => process.send(m),
    onMessage: process,
  });
}

module.exports = { startTransmitterWorker };
