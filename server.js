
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
const MAX_CHAT_LENGTH = 250;

// # دیوار
// . مسیر قابل عبور
// D در قفل‌شده

const MAZE = [
  '#########',
  '#...#...#',
  '#...D...#',
  '#...#...#',
  '#D.....D#',
  '#...#...#',
  '#...D...#',
  '#...#...#',
  '#########'
];

const DOOR_POSITIONS = [
  { x: 4, y: 2, name: 'در شمالی' },
  { x: 1, y: 4, name: 'در غربی' },
  { x: 7, y: 4, name: 'در شرقی' },
  { x: 4, y: 6, name: 'در جنوبی' }
];

app.use(express.static(path.join(__dirname, 'public')));

app.get('/health', (_req, res) => {
  res.json({
    ok: true,
    game: 'قایم‌باشک آنلاین',
    version: '3.0',
    map: 'multi-room'
  });
});

function code() {
  return crypto.randomBytes(3).toString('hex').toUpperCase();
}

function cleanText(value, maxLength) {
  return String(value || '')
    .replace(/[<>]/g, '')
    .trim()
    .slice(0, maxLength);
}

function doorKey(x, y) {
  return `${x},${y}`;
}

function createDoors() {
  const doors = {};

  for (const door of DOOR_POSITIONS) {
    doors[doorKey(door.x, door.y)] = false;
  }

  return doors;
}

function mazePublic(room) {
  return {
    layout: MAZE,
    doors: DOOR_POSITIONS.map(door => ({
      x: door.x,
      y: door.y,
      name: door.name,
      open: !!room.doors[doorKey(door.x, door.y)]
    }))
  };
}

function roomPublic(room) {
  return {
    code: room.code,
    name: room.name,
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
    boardSize: SIZE,
    maze: mazePublic(room)
  };
}

function publicRooms() {
  return [...rooms.values()]
    .filter(room =>
      room.phase === 'waiting' &&
      room.players.size < MAX_PLAYERS
    )
    .map(room => ({
      code: room.code,
      name: room.name,
      players: room.players.size,
      playerCount: room.players.size,
      capacity: MAX_PLAYERS,
      hostName: room.players.get(room.hostId)?.name || 'میزبان'
    }));
}

function updateRoomList() {
  io.emit('rooms:list', publicRooms());
}

function emitRoom(room) {
  io.to(room.code).emit('room:update', roomPublic(room));
  updateRoomList();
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
  const available = [];

  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      if (MAZE[y][x] !== '.') continue;

      if (except.some(p => p.x === x && p.y === y)) {
        continue;
      }

      available.push({ x, y });
    }
  }

  if (!available.length) return { x: 2, y: 2 };

  return available[Math.floor(Math.random() * available.length)];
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

function resetDoors(room) {
  room.doors = createDoors();
  room.challenges.clear();
}

function beginRound(room, requestedSeeker = null) {
  const players = [...room.players.values()];

  if (players.length < 2) {
    room.phase = 'waiting';
    stopClock(room);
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

  resetDoors(room);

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
      room.challenges.clear();

      io.to(room.code).emit('round:timeout', {
        nextSeekerId: next
      });

      emitRoom(room);
    });
  });
}

// بررسی معتبر بودن خانه نقشه
function isWalkable(room, x, y) {
  if (
    !Number.isInteger(x) ||
    !Number.isInteger(y) ||
    x < 0 ||
    y < 0 ||
    x >= SIZE ||
    y >= SIZE
  ) {
    return false;
  }

  const tile = MAZE[y][x];

  if (tile === '#') return false;

  if (tile === 'D') {
    return !!room.doors[doorKey(x, y)];
  }

  return tile === '.';
}

function adjacent(a, b) {
  return Math.abs(a.x - b.x) + Math.abs(a.y - b.y) === 1;
}

// ساخت معمای ریاضی
function createMathQuestion() {
  const operations = ['+', '-', '*', '/'];
  const operation = operations[
    Math.floor(Math.random() * operations.length)
  ];

  let a, b, answer;

  if (operation === '+') {
    a = 12 + Math.floor(Math.random() * 39);
    b = 8 + Math.floor(Math.random() * 31);
    answer = a + b;
  }

  if (operation === '-') {
    a = 30 + Math.floor(Math.random() * 50);
    b = 5 + Math.floor(Math.random() * 25);

    if (b > a) [a, b] = [b, a];

    answer = a - b;
  }

  if (operation === '*') {
    a = 3 + Math.floor(Math.random() * 9);
    b = 4 + Math.floor(Math.random() * 9);
    answer = a * b;
  }

  if (operation === '/') {
    b = 2 + Math.floor(Math.random() * 9);
    answer = 3 + Math.floor(Math.random() * 12);
    a = b * answer;
  }

  return {
    question: `${a} ${operation} ${b} = ؟`,
    answer
  };
}

function requestDoor(socket, data = {}, cb = () => {}) {
  const room = rooms.get(socket.data.roomCode);

  if (!room || room.phase !== 'searching') {
    return cb({ ok: false, error: 'در حال حاضر امکان بازکردن در وجود ندارد.' });
  }

  if (socket.id !== room.seekerId) {
    return cb({ ok: false, error: 'فقط دنبال‌کننده می‌تواند درها را باز کند.' });
  }

  const player = room.players.get(socket.id);

  if (!player || !player.pos) {
    return cb({ ok: false, error: 'موقعیت بازیکن مشخص نیست.' });
  }

  const x = Number(data.x);
  const y = Number(data.y);
  const key = doorKey(x, y);

  const door = DOOR_POSITIONS.find(d => d.x === x && d.y === y);

  if (!door) {
    return cb({ ok: false, error: 'این در وجود ندارد.' });
  }

  if (!adjacent(player.pos, { x, y })) {
    return cb({ ok: false, error: 'برای بازکردن در باید کنار آن باشی.' });
  }

  if (room.doors[key]) {
    return cb({ ok: false, error: 'این در قبلاً باز شده است.' });
  }

  const existing = room.challenges.get(socket.id);

  if (existing && existing.expiresAt > Date.now()) {
    return cb({ ok: false, error: 'ابتدا معمای قبلی را پاسخ بده.' });
  }

  const math = createMathQuestion();
  const challengeId = crypto.randomBytes(12).toString('hex');

  room.challenges.set(socket.id, {
    id: challengeId,
    answer: math.answer,
    doorKey: key,
    expiresAt: Date.now() + 30000,
    attempts: 0
  });

  socket.emit('maze:door:challenge', {
    id: challengeId,
    x,
    y,
    doorName: door.name,
    question: math.question,
    expiresIn: 30
  });

  cb({ ok: true });
}

function answerDoor(socket, data = {}, cb = () => {}) {
  const room = rooms.get(socket.data.roomCode);

  if (!room || room.phase !== 'searching') {
    return cb({ ok: false, error: 'بازی در وضعیت مناسب نیست.' });
  }

  if (socket.id !== room.seekerId) {
    return cb({ ok: false, error: 'فقط دنبال‌کننده می‌تواند پاسخ دهد.' });
  }

  const challenge = room.challenges.get(socket.id);

  if (!challenge || challenge.id !== String(data.id || '')) {
    return cb({ ok: false, error: 'معما معتبر نیست.' });
  }

  if (Date.now() > challenge.expiresAt) {
    room.challenges.delete(socket.id);
    socket.emit('maze:door:result', {
      ok: false,
      message: 'زمان پاسخ‌گویی تمام شد.'
    });
    return cb({ ok: false, error: 'زمان معما تمام شده است.' });
  }

  const answer = Number(data.answer);

  if (!Number.isSafeInteger(answer)) {
    return cb({ ok: false, error: 'پاسخ باید عدد صحیح باشد.' });
  }

  if (answer !== challenge.answer) {
    challenge.attempts++;

    const remaining = 3 - challenge.attempts;

    if (remaining <= 0) {
      room.challenges.delete(socket.id);

      socket.emit('maze:door:result', {
        ok: false,
        message: 'تعداد تلاش‌ها تمام شد. دوباره درخواست معما بده.'
      });
    } else {
      socket.emit('maze:door:result', {
        ok: false,
        message: 'پاسخ اشتباه است.',
        attemptsLeft: remaining
      });
    }

    return cb({ ok: false, error: 'پاسخ اشتباه است.' });
  }

  const key = challenge.doorKey;
  room.challenges.delete(socket.id);

  if (!Object.prototype.hasOwnProperty.call(room.doors, key)) {
    return cb({ ok: false, error: 'در معتبر نیست.' });
  }

  room.doors[key] = true;

  const [x, y] = key.split(',').map(Number);
  const door = DOOR_POSITIONS.find(d => d.x === x && d.y === y);

  io.to(room.code).emit('maze:door:opened', {
    x,
    y,
    name: door?.name || 'در',
    openedBy: room.players.get(socket.id)?.name || 'دنبال‌کننده'
  });

  socket.emit('maze:door:result', {
    ok: true,
    message: 'آفرین! در باز شد.'
  });

  emitRoom(room);
  emitPositions(room);

  cb({ ok: true });
}

io.on('connection', socket => {
  socket.emit('rooms:list', publicRooms());

  socket.on('rooms:get', () => {
    socket.emit('rooms:list', publicRooms());
  });

  socket.on('room:create', ({ name, roomName }, cb = () => {}) => {
    name = cleanText(name, 18);
    roomName = cleanText(roomName, 30);

    if (!name) {
      return cb({ ok: false, error: 'نام بازیکن را وارد کن.' });
    }

    if (socket.data.roomCode) {
      return cb({ ok: false, error: 'ابتدا از اتاق فعلی خارج شو.' });
    }

    if (!roomName) roomName = `اتاق ${name}`;

    let roomCode;

    do {
      roomCode = code();
    } while (rooms.has(roomCode));

    const room = {
      code: roomCode,
      name: roomName,
      hostId: socket.id,
      players: new Map(),
      phase: 'waiting',
      seekerId: null,
      nextSeekerId: null,
      round: 0,
      secondsLeft: 0,
      clock: null,
      foundIds: new Set(),
      chatHistory: [],
      doors: createDoors(),
      challenges: new Map()
    };

    room.players.set(socket.id, {
      id: socket.id,
      name,
      ready: true,
      found: false,
      pos: null,
      lastChatAt: 0
    });

    rooms.set(roomCode, room);

    socket.join(roomCode);
    socket.data.roomCode = roomCode;

    cb({ ok: true, code: roomCode, name: roomName });

    emitRoom(room);
    socket.emit('chat:history', room.chatHistory);
  });

  socket.on('room:join', ({ code: rawCode, name }, cb = () => {}) => {
    const roomCode = String(rawCode || '').trim().toUpperCase();
    const nameClean = cleanText(name, 18);
    const room = rooms.get(roomCode);

    if (!nameClean) {
      return cb({ ok: false, error: 'نام بازیکن را وارد کن.' });
    }

    if (!room) {
      return cb({ ok: false, error: 'اتاق پیدا نشد.' });
    }

    if (socket.data.roomCode) {
      return cb({ ok: false, error: 'ابتدا از اتاق فعلی خارج شو.' });
    }

    if (room.players.size >= MAX_PLAYERS) {
      return cb({ ok: false, error: 'ظرفیت اتاق پر شده است.' });
    }

    if (room.phase !== 'waiting') {
      return cb({ ok: false, error: 'بازی این اتاق شروع شده است.' });
    }

    room.players.set(socket.id, {
      id: socket.id,
      name: nameClean,
      ready: true,
      found: false,
      pos: null,
      lastChatAt: 0
    });

    socket.join(roomCode);
    socket.data.roomCode = roomCode;

    cb({ ok: true, code: roomCode, name: room.name });

    emitRoom(room);
    socket.emit('chat:history', room.chatHistory);

    io.to(roomCode).emit('chat:system', {
      text: `${nameClean} وارد اتاق شد.`
    });
  });

  // چت متنی
  socket.on('chat:send', ({ text }, cb = () => {}) => {
    const room = rooms.get(socket.data.roomCode);

    if (!room) {
      return cb({ ok: false, error: 'در اتاق نیستی.' });
    }

    const player = room.players.get(socket.id);

    if (!player) {
      return cb({ ok: false, error: 'بازیکن پیدا نشد.' });
    }

    const message = cleanText(text, MAX_CHAT_LENGTH);

    if (!message) {
      return cb({ ok: false, error: 'پیام خالی است.' });
    }

    const now = Date.now();

    if (now - player.lastChatAt < 900) {
      return cb({ ok: false, error: 'برای ارسال پیام بعدی کمی صبر کن.' });
    }

    player.lastChatAt = now;

    const chatMessage = {
      name: player.name,
      text: message,
      time: now
    };

    room.chatHistory.push(chatMessage);

    if (room.chatHistory.length > 50) {
      room.chatHistory.shift();
    }

    io.to(room.code).emit('chat:message', chatMessage);
    cb({ ok: true });
  });

  // شروع بازی
  socket.on('game:start', () => {
    const room = rooms.get(socket.data.roomCode);

    if (
      !room ||
      socket.id !== room.hostId ||
      room.phase !== 'waiting'
    ) return;

    if (room.players.size < 2) {
      return socket.emit('game:error', 'برای شروع حداقل دو بازیکن لازم است.');
    }

    beginRound(room);
  });

  // حرکت بازیکن
  socket.on('player:move', ({ dx, dy } = {}) => {
    const room = rooms.get(socket.data.roomCode);

    if (!room || !['hiding', 'searching'].includes(room.phase)) {
      return;
    }

    const player = room.players.get(socket.id);

    if (!player || player.found || !player.pos) return;

    const isSeeker = socket.id === room.seekerId;

    if (room.phase === 'hiding' && isSeeker) return;
    if (room.phase === 'searching' && !isSeeker) return;

    dx = Number(dx);
    dy = Number(dy);

    if (
      !Number.isInteger(dx) ||
      !Number.isInteger(dy) ||
      Math.abs(dx) + Math.abs(dy) !== 1
    ) {
      return;
    }

    const nx = player.pos.x + dx;
    const ny = player.pos.y + dy;

    // دیوار و در بسته قابل عبور نیستند
    if (!isWalkable(room, nx, ny)) return;

    const seekerPlayer = room.players.get(room.seekerId);

    if (
      room.phase === 'hiding' &&
      seekerPlayer &&
      seekerPlayer.pos &&
      socket.id !== room.seekerId &&
      seekerPlayer.pos.x === nx &&
      seekerPlayer.pos.y === ny
    ) {
      return;
    }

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
        room.challenges.clear();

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

  // درخواست معمای در
  socket.on('maze:door:request', requestDoor);

  // ارسال پاسخ معما
  socket.on('maze:door:answer', answerDoor);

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

  const leavingPlayer = room.players.get(socket.id);
  const leavingName = leavingPlayer?.name || 'بازیکن';
  const wasSeeker = room.seekerId === socket.id;

  room.players.delete(socket.id);
  room.challenges.delete(socket.id);

  socket.leave(roomCode);
  socket.data.roomCode = null;

  if (notify) socket.emit('room:left');

  if (room.players.size === 0) {
    stopClock(room);
    rooms.delete(roomCode);
    updateRoomList();
    return;
  }

  if (room.hostId === socket.id) {
    room.hostId = room.players.keys().next().value;
  }

  io.to(roomCode).emit('chat:system', {
    text: `${leavingName} از اتاق خارج شد.`
  });

  if (room.players.size < 2 && room.phase !== 'waiting') {
    stopClock(room);
    room.phase = 'waiting';
    room.seekerId = null;
    room.nextSeekerId = null;
    room.secondsLeft = 0;
    room.challenges.clear();
    resetDoors(room);

    io.to(roomCode).emit(
      'game:notice',
      'تعداد بازیکنان کافی نیست. منتظر بازیکن جدید بمانید.'
    );
  } else if (wasSeeker && room.phase !== 'waiting') {
    stopClock(room);
    room.phase = 'roundEnd';
    room.nextSeekerId = [...room.players.keys()][0];
    room.challenges.clear();

    io.to(room.code).emit(
      'game:notice',
      'دنبال‌کننده از اتاق خارج شد. دور بعد را شروع کنید.'
    );
  }

  emitRoom(room);
  emitPositions(room);
}

server.listen(PORT, '0.0.0.0', () => {
  console.log(`Hide and Seek server listening on ${PORT}`);
});
