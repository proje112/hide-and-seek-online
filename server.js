
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const crypto = require('crypto');
const path = require('path');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: '*' }
});

const PORT = process.env.PORT || 3000;
const rooms = new Map();

const MAX_PLAYERS = 8;
const SIZE = 9;
const HIDE_SECONDS = 15;
const ROUND_SECONDS = 180;

app.use(express.static(path.join(__dirname, 'public')));

app.get('/health', (_req, res) => {
  res.json({
    ok: true,
    game: 'قایم‌باشک آنلاین'
  });
});

function code() {
  return crypto.randomBytes(3).toString('hex').toUpperCase();
}

function roomPublic(room) {
  return {
    code: room.code,
    hostId: room.hostId,
    phase: room.phase,
    players: [...room.players.values()].map(p => ({
      id: p.id,
      name: p.name,
      ready: p.ready,
      isSeeker: p.id === room.seekerId,
      found: p.found
    })),
    seekerId: room.seekerId,
    secondsLeft: room.secondsLeft,
    round: room.round,
    boardSize: SIZE
  };
}

function emitRoom(room) {
  io.to(room.code).emit('room:update', roomPublic(room));
}

function emitPositions(room) {
  for (const p of room.players.values()) {
    const visible = [...room.players.values()]
      .filter(q =>
        q.found ||
        q.id === room.seekerId ||
        q.id === p.id
      )
      .map(q => ({
        id: q.id,
        pos: q.pos,
        found: q.found
      }));

    io.to(p.id).emit('game:positions', {
      visible,
      ownId: p.id,
      phase: room.phase,
      boardSize: SIZE
    });
  }
}

function randomCell(except = []) {
  let p;
  let tries = 0;

  do {
    p = {
      x: Math.floor(Math.random() * SIZE),
      y: Math.floor(Math.random() * SIZE)
    };
    tries++;
  } while (
    except.some(q => q.x === p.x && q.y === p.y) &&
    tries < 500
  );

  return p;
}

function stopClock(room) {
  if (room.clock) clearInterval(room.clock);
  room.clock = null;
}

function startClock(room, seconds, onDone) {
  stopClock(room);
  room.secondsLeft = seconds;

  room.clock = setInterval(() => {
    room.secondsLeft--;
    emitRoom(room);

    if (room.secondsLeft <= 0) {
      stopClock(room);
      onDone();
    }
  }, 1000);
}

function beginRound(room, requestedSeeker = null) {
  const players = [...room.players.values()];

  if (players.length < 2) {
    room.phase = 'waiting';
    emitRoom(room);
    return;
  }

  room.round++;
  room.phase = 'hiding';

  room.seekerId =
    requestedSeeker && room.players.has(requestedSeeker)
      ? requestedSeeker
      : players[Math.floor(Math.random() * players.length)].id;

  room.lastFoundId = null;
  room.foundIds = new Set();

  const used = [];

  for (const p of players) {
    p.found = false;
    p.pos = randomCell(used);
    used.push(p.pos);
  }

  io.to(room.code).emit('round:started', {
    round: room.round,
    seekerId: room.seekerId,
    phase: room.phase,
    seconds: HIDE_SECONDS
  });

  emitRoom(room);
  emitPositions(room);

  startClock(room, HIDE_SECONDS, () => {
    if (!rooms.has(room.code)) return;

    room.phase = 'searching';

    io.to(room.code).emit('round:search', {
      seekerId: room.seekerId,
      seconds: ROUND_SECONDS
    });

    emitRoom(room);
    emitPositions(room);

    startClock(room, ROUND_SECONDS, () => {
      if (!rooms.has(room.code)) return;

      const candidates = [...room.players.values()]
        .filter(p => p.id !== room.seekerId);

      const next = candidates.length
        ? candidates[Math.floor(Math.random() * candidates.length)].id
        : null;

      room.phase = 'roundEnd';
      room.nextSeekerId = next;

      io.to(room.code).emit('round:timeout', {
        nextSeekerId: next
      });

      emitRoom(room);
    });
  });
}

io.on('connection', socket => {

  socket.on('room:create', ({ name }, cb = () => {}) => {
    name = String(name || '').trim().slice(0, 18);

    if (!name) {
      return cb({
        ok: false,
        error: 'نام بازیکن را وارد کن.'
      });
    }

    let roomCode;

    do {
      roomCode = code();
    } while (rooms.has(roomCode));

    const room = {
      code: roomCode,
      hostId: socket.id,
      players: new Map(),
      phase: 'waiting',
      seekerId: null,
      nextSeekerId: null,
      round: 0,
      secondsLeft: 0,
      clock: null,
      foundIds: new Set()
    };

    room.players.set(socket.id, {
      id: socket.id,
      name,
      ready: true,
      found: false,
      pos: null
    });

    rooms.set(roomCode, room);

    socket.join(roomCode);
    socket.data.roomCode = roomCode;

    cb({
      ok: true,
      code: roomCode
    });

    emitRoom(room);
  });

  socket.on('room:join', ({ code: rawCode, name }, cb = () => {}) => {
    const roomCode = String(rawCode || '').trim().toUpperCase();
    const nameClean = String(name || '').trim().slice(0, 18);

    const room = rooms.get(roomCode);

    if (!nameClean) {
      return cb({
        ok: false,
        error: 'نام بازیکن را وارد کن.'
      });
    }

    if (!room) {
      return cb({
        ok: false,
        error: 'اتاق پیدا نشد.'
      });
    }

    if (room.players.size >= MAX_PLAYERS) {
      return cb({
        ok: false,
        error: 'ظرفیت اتاق پر شده است.'
      });
    }

    if (room.phase !== 'waiting') {
      return cb({
        ok: false,
        error: 'بازی این اتاق شروع شده؛ وارد اتاق دیگری شو.'
      });
    }

    room.players.set(socket.id, {
      id: socket.id,
      name: nameClean,
      ready: true,
      found: false,
      pos: null
    });

    socket.join(roomCode);
    socket.data.roomCode = roomCode;

    cb({
      ok: true,
      code: roomCode
    });

    emitRoom(room);
  });

  socket.on('game:start', () => {
    const room = rooms.get(socket.data.roomCode);

    if (
      !room ||
      socket.id !== room.hostId ||
      room.phase !== 'waiting'
    ) return;

    if (room.players.size < 2) {
      return socket.emit(
        'game:error',
        'برای شروع حداقل دو بازیکن لازم است.'
      );
    }

    beginRound(room);
  });

  socket.on('player:move', ({ dx, dy }) => {
    const room = rooms.get(socket.data.roomCode);

    if (!room || !['hiding', 'searching'].includes(room.phase)) {
      return;
    }

    const player = room.players.get(socket.id);

    if (!player || player.found) return;

    const isSeeker = socket.id === room.seekerId;

    if (room.phase === 'hiding' && isSeeker) return;
    if (room.phase === 'searching' && !isSeeker) return;

    dx = Math.max(-1, Math.min(1, Number(dx) || 0));
    dy = Math.max(-1, Math.min(1, Number(dy) || 0));

    if (Math.abs(dx) + Math.abs(dy) !== 1 || !player.pos) {
      return;
    }

    const nx = Math.max(0, Math.min(SIZE - 1, player.pos.x + dx));
    const ny = Math.max(0, Math.min(SIZE - 1, player.pos.y + dy));

    const seekerPlayer = room.players.get(room.seekerId);

    if (
      room.phase === 'hiding' &&
      seekerPlayer &&
      seekerPlayer.pos &&
      socket.id !== room.seekerId &&
      seekerPlayer.pos.x === nx &&
      seekerPlayer.pos.y === ny
    ) return;

    player.pos = { x: nx, y: ny };

    if (room.phase === 'searching' && isSeeker) {
      const caught = [...room.players.values()].find(p =>
        p.id !== room.seekerId &&
        !p.found &&
        p.pos &&
        p.pos.x === nx &&
        p.pos.y === ny
      );

      if (caught) {
        caught.found = true;
        room.lastFoundId = caught.id;
        room.nextSeekerId = caught.id;
        room.phase = 'roundEnd';

        stopClock(room);

        io.to(room.code).emit('player:found', {
          foundId: caught.id,
          foundName: caught.name,
          nextSeekerId: caught.id
        });
      }
    }

    emitPositions(room);
    emitRoom(room);
  });

  socket.on('game:nextRound', () => {
    const room = rooms.get(socket.data.roomCode);

    if (
      !room ||
      socket.id !== room.hostId ||
      room.phase !== 'roundEnd'
    ) return;

    beginRound(room, room.nextSeekerId);
  });

  socket.on('room:leave', () => leaveRoom(socket, true));

  socket.on('disconnect', () => leaveRoom(socket, false));
});

function leaveRoom(socket, notify) {
  const roomCode = socket.data.roomCode;
  const room = rooms.get(roomCode);

  if (!room) return;

  const wasSeeker = room.seekerId === socket.id;

  room.players.delete(socket.id);

  socket.leave(roomCode);
  socket.data.roomCode = null;

  if (notify) socket.emit('room:left');

  if (room.players.size === 0) {
    stopClock(room);
    rooms.delete(roomCode);
    return;
  }

  if (room.hostId === socket.id) {
    room.hostId = room.players.keys().next().value;
  }

  if (wasSeeker && room.phase !== 'waiting') {
    stopClock(room);
    room.phase = 'roundEnd';
    room.nextSeekerId = [...room.players.keys()][0];

    io.to(room.code).emit(
      'game:notice',
      'دنبال‌کننده از اتاق خارج شد. دور بعد را شروع کنید.'
    );
  }

  emitRoom(room);
}

server.listen(PORT, '0.0.0.0', () => {
  console.log(`Hide and Seek server listening on ${PORT}`);
});
