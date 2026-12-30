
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

const SIZE = 9;
const MAX_PLAYERS = 8;
const HIDE_SECONDS = 15;
const ROUND_SECONDS = 180;
const MAX_CHAT_LENGTH = 250;

// # دیوار، . مسیر، D در قفل‌شده
const MAZE = [
  '#########',
  '#...#...#',
  '#...#...#',
  '#...D...#',
  '#D.....D#',
  '#...D...#',
  '#...#...#',
  '#...#...#',
  '#########'
];

const DOOR_DEFINITIONS = [
  { id: 'north', x: 4, y: 3, name: 'در شمالی' },
  { id: 'west', x: 1, y: 4, name: 'در غربی' },
  { id: 'east', x: 7, y: 4, name: 'در شرقی' },
  { id: 'south', x: 4, y: 5, name: 'در جنوبی' }
];

app.use(express.static(path.join(__dirname, 'public')));

app.get('/health', (_req, res) => {
  res.json({
    ok: true,
    game: 'قایم‌باشک آنلاین',
    version: '3.1',
    map: 'multi-room',
    features: ['rooms', 'chat', 'maze', 'puzzles']
  });
});

function makeCode() {
  return crypto.randomBytes(3).toString('hex').toUpperCase();
}

function cleanText(value, maxLength) {
  return String(value || '')
    .replace(/[<>]/g, '')
    .trim()
    .slice(0, maxLength);
}

function safeCallback(callback, result) {
  if (typeof callback === 'function') {
    callback(result);
  }
}

function createDoors() {
  return DOOR_DEFINITIONS.map(door => ({
    ...door,
    opened: false
  }));
}

function roomPublic(room) {
  return {
    code: room.code,
    name: room.name,
    hostId: room.hostId,
    phase: room.phase,
    players: [...room.players.values()].map(player => ({
      id: player.id,
      name: player.name,
      ready: player.ready,
      isSeeker: player.id === room.seekerId,
      found: player.found
    })),
    seekerId: room.seekerId,
    secondsLeft: room.secondsLeft,
    round: room.round,
    boardSize: SIZE,
    maze: {
      layout: MAZE,
      doors: room.doors
    }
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
  for (const player of room.players.values()) {
    const visible = [...room.players.values()]
      .filter(other =>
        other.found ||
        other.id === room.seekerId ||
        other.id === player.id
      )
      .map(other => ({
        id: other.id,
        pos: other.pos,
        found: other.found
      }));

    io.to(player.id).emit('game:positions', {
      visible,
      ownId: player.id,
      phase: room.phase,
      boardSize: SIZE
    });
  }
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

function isDoorAt(room, x, y) {
  return room.doors.find(door =>
    door.x === x && door.y === y
  );
}

function isWalkable(room, x, y) {
  if (
    x < 0 || y < 0 ||
    x >= SIZE || y >= SIZE
  ) return false;

  const cell = MAZE[y][x];

  if (cell === '#') return false;

  if (cell === 'D') {
    const door = isDoorAt(room, x, y);
    return !!door && door.opened;
  }

  return cell === '.';
}

function randomCell(except = []) {
  const available = [];

  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      if (MAZE[y][x] !== '.') continue;

      const occupied = except.some(pos =>
        pos.x === x && pos.y === y
      );

      if (!occupied) available.push({ x, y });
    }
  }

  if (!available.length) {
    return { x: 2, y: 2 };
  }

  return available[Math.floor(Math.random() * available.length)];
}

function resetDoors(room) {
  room.doors = createDoors();
  room.challenges.clear();
}

function makeQuestion() {
  const type = Math.floor(Math.random() * 4);

  let a;
  let b;
  let answer;
  let symbol;

  if (type === 0) {
    a = Math.floor(Math.random() * 40) + 10;
    b = Math.floor(Math.random() * 40) + 10;
    answer = a + b;
    symbol = '+';
  } else if (type === 1) {
    a = Math.floor(Math.random() * 40) + 30;
    b = Math.floor(Math.random() * 25) + 5;
    answer = a - b;
    symbol = '−';
  } else if (type === 2) {
    a = Math.floor(Math.random() * 9) + 2;
    b = Math.floor(Math.random() * 9) + 2;
    answer = a * b;
    symbol = '×';
  } else {
    b = Math.floor(Math.random() * 9) + 2;
    answer = Math.floor(Math.random() * 9) + 2;
    a = b * answer;
    symbol = '÷';
  }

  return {
    question: `${a} ${symbol} ${b} = ؟`,
    answer
  };
}

function requestDoor(socket, data = {}, callback) {
  const room = rooms.get(socket.data.roomCode);

  if (!room || room.phase !== 'searching') {
    return safeCallback(callback, {
      ok: false,
      error: 'در زمان جست‌وجو می‌توانی درها را باز کنی.'
    });
  }

  if (socket.id !== room.seekerId) {
    return safeCallback(callback, {
      ok: false,
      error: 'فقط دنبال‌کننده می‌تواند در را باز کند.'
    });
  }

  const player = room.players.get(socket.id);
  if (!player || !player.pos) return;

  const x = Number(data.x);
  const y = Number(data.y);
  const door = isDoorAt(room, x, y);

  if (!door) {
    return safeCallback(callback, {
      ok: false,
      error: 'این در معتبر نیست.'
    });
  }

  if (door.opened) {
    return safeCallback(callback, {
      ok: false,
      error: 'این در قبلاً باز شده است.'
    });
  }

  const distance =
    Math.abs(player.pos.x - door.x) +
    Math.abs(player.pos.y - door.y);

  if (distance !== 1) {
    return safeCallback(callback, {
      ok: false,
      error: 'برای بازکردن در باید کنار آن باشی.'
    });
  }

  const existing = [...room.challenges.values()].find(challenge =>
    challenge.playerId === socket.id &&
    challenge.expiresAt > Date.now()
  );

  if (existing) {
    return safeCallback(callback, {
      ok: false,
      error: 'ابتدا معمای قبلی را پاسخ بده.'
    });
  }

  const math = makeQuestion();
  const challengeId = crypto.randomBytes(8).toString('hex');

  const challenge = {
    id: challengeId,
    playerId: socket.id,
    doorId: door.id,
    answer: math.answer,
    attempts: 0,
    expiresAt: Date.now() + 30000
  };

  room.challenges.set(challengeId, challenge);

  socket.emit('maze:door:challenge', {
    id: challengeId,
    doorId: door.id,
    doorName: door.name,
    question: math.question,
    expiresIn: 30
  });

  safeCallback(callback, { ok: true });
}

function answerDoor(socket, data = {}, callback) {
  const room = rooms.get(socket.data.roomCode);

  if (!room) {
    return safeCallback(callback, {
      ok: false,
      error: 'اتاق پیدا نشد.'
    });
  }

  const challenge = room.challenges.get(
    String(data.challengeId || '')
  );

  if (!challenge || challenge.playerId !== socket.id) {
    return safeCallback(callback, {
      ok: false,
      error: 'معما معتبر نیست یا منقضی شده است.'
    });
  }

  if (Date.now() > challenge.expiresAt) {
    room.challenges.delete(challenge.id);

    return safeCallback(callback, {
      ok: false,
      error: 'زمان پاسخ‌گویی تمام شده است.'
    });
  }

  const answer = Number(data.answer);

  if (!Number.isFinite(answer)) {
    return safeCallback(callback, {
      ok: false,
      error: 'پاسخ عددی وارد کن.'
    });
  }

  if (answer !== challenge.answer) {
    challenge.attempts++;

    if (challenge.attempts >= 3) {
      room.challenges.delete(challenge.id);

      return safeCallback(callback, {
        ok: false,
        error: 'سه بار اشتباه پاسخ دادی. دوباره کنار در تلاش کن.',
        closed: true
      });
    }

    return safeCallback(callback, {
      ok: false,
      error: 'پاسخ اشتباه است. دوباره تلاش کن.',
      attemptsLeft: 3 - challenge.attempts
    });
  }

  const door = room.doors.find(item =>
    item.id === challenge.doorId
  );

  if (!door) {
    room.challenges.delete(challenge.id);

    return safeCallback(callback, {
      ok: false,
      error: 'در پیدا نشد.'
    });
  }

  door.opened = true;
  room.challenges.delete(challenge.id);

  io.to(room.code).emit('maze:door:opened', {
    doorId: door.id,
    doorName: door.name
  });

  emitRoom(room);
  emitPositions(room);

  safeCallback(callback, {
    ok: true,
    message: 'در با موفقیت باز شد!'
  });
}

function beginRound(room, requestedSeeker = null) {
  const players = [...room.players.values()];

  if (players.length < 2) {
    room.phase = 'waiting';
    emitRoom(room);
    return;
  }

  stopClock(room);
  resetDoors(room);

  room.round++;
  room.phase = 'hiding';

  room.seekerId =
    requestedSeeker && room.players.has(requestedSeeker)
      ? requestedSeeker
      : players[Math.floor(Math.random() * players.length)].id;

  room.nextSeekerId = null;

  const used = [];

  for (const player of players) {
    player.found = false;
    player.pos = randomCell(used);
    used.push(player.pos);
  }

  io.to(room.code).emit('round:started', {
    round: room.round,
    seekerId: room.seekerId,
    phase: 'hiding',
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
        .filter(player => player.id !== room.seekerId);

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

function leaveRoom(socket, notify) {
  const roomCode = socket.data.roomCode;
  const room = rooms.get(roomCode);

  if (!room) return;

  const leavingPlayer = room.players.get(socket.id);
  const leavingName = leavingPlayer?.name || 'بازیکن';
  const wasSeeker = room.seekerId === socket.id;

  room.players.delete(socket.id);

  for (const [id, challenge] of room.challenges) {
    if (challenge.playerId === socket.id) {
      room.challenges.delete(id);
    }
  }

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

  if (wasSeeker && room.phase !== 'waiting') {
    stopClock(room);
    room.phase = 'roundEnd';
    room.nextSeekerId = [...room.players.keys()][0];

    io.to(room.code).emit(
      'game:notice',
      'دنبال‌کننده از اتاق خارج شد. میزبان می‌تواند دور بعد را شروع کند.'
    );
  }

  emitRoom(room);
}

io.on('connection', socket => {
  socket.emit('rooms:list', publicRooms());

  socket.on('rooms:get', () => {
    socket.emit('rooms:list', publicRooms());
  });

  socket.on('room:create', (data = {}, callback) => {
    if (socket.data.roomCode) {
      return safeCallback(callback, {
        ok: false,
        error: 'ابتدا از اتاق فعلی خارج شو.'
      });
    }

    const name = cleanText(data.name, 18);
    let roomName = cleanText(data.roomName, 30);

    if (!name) {
      return safeCallback(callback, {
        ok: false,
        error: 'نام بازیکن را وارد کن.'
      });
    }

    if (!roomName) roomName = `اتاق ${name}`;

    let roomCode;
    do {
      roomCode = makeCode();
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
      doors: createDoors(),
      challenges: new Map(),
      chatHistory: []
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

    safeCallback(callback, {
      ok: true,
      code: roomCode
    });

    emitRoom(room);
    socket.emit('chat:history', room.chatHistory);
  });

  socket.on('room:join', (data = {}, callback) => {
    const roomCode = String(data.code || '')
      .trim()
      .toUpperCase();

    const name = cleanText(data.name, 18);
    const room = rooms.get(roomCode);

    if (socket.data.roomCode) {
      return safeCallback(callback, {
        ok: false,
        error: 'ابتدا از اتاق فعلی خارج شو.'
      });
    }

    if (!name) {
      return safeCallback(callback, {
        ok: false,
        error: 'نام بازیکن را وارد کن.'
      });
    }

    if (!room) {
      return safeCallback(callback, {
        ok: false,
        error: 'اتاق پیدا نشد.'
      });
    }

    if (room.phase !== 'waiting') {
      return safeCallback(callback, {
        ok: false,
        error: 'بازی این اتاق شروع شده است.'
      });
    }

    if (room.players.size >= MAX_PLAYERS) {
      return safeCallback(callback, {
        ok: false,
        error: 'ظرفیت اتاق پر شده است.'
      });
    }

    room.players.set(socket.id, {
      id: socket.id,
      name,
      ready: true,
      found: false,
      pos: null,
      lastChatAt: 0
    });

    socket.join(roomCode);
    socket.data.roomCode = roomCode;

    safeCallback(callback, {
      ok: true,
      code: roomCode
    });

    emitRoom(room);
    socket.emit('chat:history', room.chatHistory);

    io.to(roomCode).emit('chat:system', {
      text: `${name} وارد اتاق شد.`
    });
  });

  socket.on('chat:send', (data = {}, callback) => {
    const room = rooms.get(socket.data.roomCode);

    if (!room) {
      return safeCallback(callback, {
        ok: false,
        error: 'در اتاق نیستی.'
      });
    }

    const player = room.players.get(socket.id);

    if (!player) {
      return safeCallback(callback, {
        ok: false,
        error: 'بازیکن پیدا نشد.'
      });
    }

    const message = cleanText(data.text, MAX_CHAT_LENGTH);

    if (!message) {
      return safeCallback(callback, {
        ok: false,
        error: 'پیام خالی است.'
      });
    }

    const now = Date.now();

    if (now - player.lastChatAt < 900) {
      return safeCallback(callback, {
        ok: false,
        error: 'برای ارسال پیام بعدی کمی صبر کن.'
      });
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

    safeCallback(callback, { ok: true });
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

  socket.on('player:move', (data = {}) => {
    const room = rooms.get(socket.data.roomCode);

    if (!room || !['hiding', 'searching'].includes(room.phase)) {
      return;
    }

    const player = room.players.get(socket.id);

    if (!player || player.found || !player.pos) return;

    const isSeeker = socket.id === room.seekerId;

    if (room.phase === 'hiding' && isSeeker) return;
    if (room.phase === 'searching' && !isSeeker) return;

    const dx = Number(data.dx);
    const dy = Number(data.dy);

    if (
      !Number.isInteger(dx) ||
      !Number.isInteger(dy) ||
      Math.abs(dx) + Math.abs(dy) !== 1
    ) return;

    const nx = player.pos.x + dx;
    const ny = player.pos.y + dy;

    if (!isWalkable(room, nx, ny)) return;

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
      const caught = [...room.players.values()].find(other =>
        other.id !== room.seekerId &&
        !other.found &&
        other.pos &&
        other.pos.x === nx &&
        other.pos.y === ny
      );

      if (caught) {
        caught.found = true;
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

  socket.on('maze:door:request', (data, callback) => {
    requestDoor(socket, data, callback);
  });

  socket.on('maze:door:answer', (data, callback) => {
    answerDoor(socket, data, callback);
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

server.listen(PORT, '0.0.0.0', () => {
  console.log(`Hide and Seek server listening on ${PORT}`);
});
