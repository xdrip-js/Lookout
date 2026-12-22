/* global describe it before after */
/* eslint-disable global-require */

const should = require('should');
const { EventEmitter } = require('events');

// --single_process used to keep one xdrip-js Transmitter for the life of an id
// and only stop() scanning between wake windows. Each cycle must instead
// shutdown() that object and construct a new one with the latest saved G7 key.

describe('single_process transmitter lifetime', () => {
  const created = [];
  let transmitterIO;
  const origSetTimeout = setTimeout;
  const longTimers = [];

  const waitFor = async (pred, label, ms = 2000) => {
    const start = Date.now();
    while (!pred()) {
      if (Date.now() - start > ms) {
        throw new Error(`timed out waiting for ${label}`);
      }
      // eslint-disable-next-line no-await-in-loop
      await new Promise((resolve) => {
        origSetTimeout(resolve, 10);
      });
    }
  };

  const fakeStorage = () => {
    const items = {
      id: '1234',
      sensorKey: null,
      glucoseHist: [],
      bgChecks: [],
    };
    return {
      getItem: async (name) => items[name],
      getArray: async (name) => items[name] || [],
      getEvent: async () => null,
      setItem: async (name, value) => {
        items[name] = value;
      },
      setEvent: async () => {},
      lock: async () => {},
      unlock: async () => {},
    };
  };

  const fakeClient = () => ({
    setTransmitter: () => {},
    newPending: () => {},
    newSGV: () => {},
    newCal: () => {},
    txId: () => {},
  });

  before(async () => {
    process.env.LOOKOUT_CYCLE_SECONDS = '30';

    global.setTimeout = (fn, ms, ...args) => {
      const timer = origSetTimeout(fn, ms, ...args);
      if (ms >= 30000) {
        longTimers.push(timer);
      }
      return timer;
    };

    class FakeTransmitter extends EventEmitter {
      constructor(id, getMessages, key, macAddress, options) {
        super();
        this.id = id;
        this.getMessages = getMessages;
        this.key = key;
        this.macAddress = macAddress;
        this.options = options || {};
        this.cycleInProgress = false;
        this.manager = {};
        this.startCount = 0;
        this.stopCount = 0;
        this.shutdownCount = 0;
        this.shutdownFinishedAt = null;
        this.constructedAt = Date.now();
        created.push(this);
      }

      async start() {
        this.startCount += 1;
      }

      async stop() {
        this.stopCount += 1;
      }

      async shutdown() {
        await new Promise((resolve) => {
          origSetTimeout(resolve, 20);
        });
        this.shutdownCount += 1;
        this.shutdownFinishedAt = Date.now();
      }
    }

    const xdripJsPath = require.resolve('xdrip-js');
    require.cache[xdripJsPath] = {
      id: xdripJsPath,
      filename: xdripJsPath,
      loaded: true,
      exports: FakeTransmitter,
    };

    const xdripApsPath = require.resolve('../xDripAPS');
    require.cache[xdripApsPath] = {
      id: xdripApsPath,
      filename: xdripApsPath,
      loaded: true,
      exports: () => ({
        post: () => {},
        postStatus: () => {},
        postAnnouncement: () => {},
        postBGCheck: () => {},
      }),
    };

    delete require.cache[require.resolve('../cycle')];
    delete require.cache[require.resolve('../transmitterWorker')];
    delete require.cache[require.resolve('../transmitterIO')];

    const TransmitterIO = require('../transmitterIO');
    transmitterIO = await TransmitterIO({
      single_process: true,
      sim: false,
      nightscout: false,
      display_type: 'watch',
      sensor_address: 'AA:BB:CC:DD:EE:FF',
    }, fakeStorage(), fakeClient(), { glucose: async () => {} });

    should(transmitterIO).be.ok();
    await waitFor(() => created.length === 1 && created[0].startCount === 1, 'first transmitter');
  });

  after(() => {
    longTimers.forEach((timer) => clearTimeout(timer));
    global.setTimeout = origSetTimeout;
  });

  it('constructs with the current id, display type, and pinned address', () => {
    const first = created[0];
    first.id.should.equal('1234');
    first.options.displayType.should.equal(3);
    first.options.sensorAddress.should.equal('AA:BB:CC:DD:EE:FF');
    first.key.should.equal('');
    first.macAddress.should.equal('');
    first.options.warmUp.should.equal(true);
    first.options.autoStart.should.equal(false);
  });

  it('shuts down and replaces the Transmitter each cycle, passing the saved key', async () => {
    const first = created[0];
    // A reading this old makes the next wake immediate: Lookout starts the
    // following cycle preWakeMs before the next 30 s boundary.
    const dueReadDate = new Date(Date.now() - 27000);

    first.emit('sensorKey', {
      id: '1234',
      key: 'deadbeef',
      address: '11:22:33:44:55:66',
    });
    first.emit('glucose', {
      glucose: 0,
      unfiltered: 0,
      readDate: dueReadDate,
      inSession: true,
      state: 6,
      trend: 0,
    });
    first.emit('disconnect');

    await waitFor(() => created.length === 2 && created[1].startCount === 1, 'second transmitter');

    first.shutdownCount.should.equal(1);
    first.stopCount.should.equal(0);
    should(first.shutdownFinishedAt).be.ok();
    created[1].constructedAt.should.be.aboveOrEqual(first.shutdownFinishedAt);
    created[1].should.not.equal(first);

    const second = created[1];
    second.id.should.equal('1234');
    second.options.displayType.should.equal(3);
    second.options.sensorAddress.should.equal('AA:BB:CC:DD:EE:FF');
    second.key.should.equal('deadbeef');
    second.macAddress.should.equal('11:22:33:44:55:66');
    second.options.warmUp.should.equal(false);

    second.emit('glucose', {
      glucose: 0,
      unfiltered: 0,
      readDate: new Date(Date.now() - 27000),
      inSession: true,
      state: 6,
      trend: 0,
    });
    second.emit('disconnect');

    await waitFor(() => created.length === 3 && created[2].startCount === 1, 'third transmitter');

    second.shutdownCount.should.equal(1);
    second.stopCount.should.equal(0);
    created[2].constructedAt.should.be.aboveOrEqual(second.shutdownFinishedAt);
    created[2].key.should.equal('deadbeef');
    created[2].macAddress.should.equal('11:22:33:44:55:66');
    created[2].options.warmUp.should.equal(false);
  });
});

should(true).be.ok();
