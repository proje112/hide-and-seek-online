const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const crypto = require('crypto');
const path = require('path');

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: '*' } });
const PORT = process.env.PORT || 3000;
const rooms = new Map();

const SIZE = 23;
const MAX_PLAYERS = 8;
const HIDE_SECONDS = 15;
const ROUND_SECONDS = 180;
const MAX_CHAT_LENGTH = 250;
const PUZZLE_TYPES = ['math', 'animals', 'planets', 'ai', 'geology', 'football', 'visual'];
const DEFAULT_SETTINGS = { mapMode: 'increase', roomCount: 5, puzzleType: 'math' };

app.use(express.static(path.join(__dirname, 'public')));

app.get('/health', (_req, res) => res.json({
  ok: true,
  game: 'قایم‌باشک آنلاین',
  version: '4.0',
  map: 'dynamic-multi-room',
  features: ['rooms', 'chat', 'dynamic-maze', 'host-settings', 'seven-puzzle-types', 'hider-room-access']
}));

function makeCode() {
  return crypto.randomBytes(3).toString('hex').toUpperCase();
}

function cleanText(value, maxLength) {
  return String(value || '').replace(/[<>]/g, '').trim().slice(0, maxLength);
}

function safeCallback(callback, result) {
  if (typeof callback === 'function') callback(result);
}

function shuffle(items) {
  const a = [...items];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function normalizeSettings(input = {}, old = DEFAULT_SETTINGS) {
  const mapMode = input.mapMode === 'shuffle'
    ? 'shuffle'
    : (input.mapMode === 'increase' ? 'increase' : old.mapMode);

  const count = Number(input.roomCount);
  const roomCount = [5, 6, 8, 10].includes(count) ? count : old.roomCount;
  const puzzleType = PUZZLE_TYPES.includes(input.puzzleType)
    ? input.puzzleType
    : old.puzzleType;

  return { mapMode, roomCount, puzzleType };
}

const ROOM_SPOTS = [
  { id: 'north-west', x: 3, side: 'south', name: 'اتاق شمال غربی' },
  { id: 'north-mid-left', x: 8, side: 'south', name: 'اتاق شمالی ۲' },
  { id: 'north-mid-right', x: 14, side: 'south', name: 'اتاق شمالی ۳' },
  { id: 'north-east', x: 19, side: 'south', name: 'اتاق شمال شرقی' },
  { id: 'south-west', x: 3, side: 'north', name: 'اتاق جنوب غربی' },
  { id: 'south-mid-left', x: 8, side: 'north', name: 'اتاق جنوبی ۲' },
  { id: 'south-mid-right', x: 14, side: 'north', name: 'اتاق جنوبی ۳' },
  { id: 'south-east', x: 19, side: 'north', name: 'اتاق جنوب شرقی' },
  { id: 'west', x: 11, side: 'east', name: 'اتاق غربی' },
  { id: 'east', x: 11, side: 'west', name: 'اتاق شرقی' },
  { id: 'west-upper', x: 3, y: 7, side: 'east', name: 'اتاق غربی بالا' },
  { id: 'west-lower', x: 3, y: 15, side: 'east', name: 'اتاق غربی پایین' },
  { id: 'east-upper', x: 19, y: 7, side: 'west', name: 'اتاق شرقی بالا' },
  { id: 'east-lower', x: 19, y: 15, side: 'west', name: 'اتاق شرقی پایین' }
];

function buildMaze(settings, previousSignature = '') {
  const grid = Array.from({ length: SIZE }, () => Array(SIZE).fill('#'));

  let chosen = settings.mapMode === 'shuffle'
    ? shuffle(ROOM_SPOTS).slice(0, settings.roomCount)
    : ROOM_SPOTS.slice(0, settings.roomCount);

  if (settings.mapMode === 'shuffle' && previousSignature) {
    for (let attempt = 0; attempt < 15; attempt++) {
      const signature = chosen.map(s => s.id).sort().join('|');
      if (signature !== previousSignature) break;
      chosen = shuffle(ROOM_SPOTS).slice(0, settings.roomCount);
    }
  }

  const doors = [];
  const roomCells = [];

  const carve = (x, y, tile = '.') => {
    if (
      x >= 0 && y >= 0 &&
      x < SIZE && y < SIZE &&
      grid[y][x] !== 'R'
    ) {
      grid[y][x] = tile;
    }
  };

  for (let x = 5; x <= 17; x++) carve(x, 11);
  for (let y = 5; y <= 17; y++) carve(11, y);

  chosen.forEach((spot, index) => {
    let x0, y0, dx, dy, doorX, doorY, corridorX, corridorY;

    if (spot.side === 'south') {
      x0 = spot.x - 2;
      y0 = 1;
      doorX = spot.x;
      doorY = 5;
      corridorX = doorX;
      corridorY = 6;

      for (let y = 2; y <= 4; y++) {
        for (let x = x0 + 1; x <= x0 + 3; x++) {
          grid[y][x] = 'R';
        }
      }

      for (let x = doorX - 1; x <= doorX + 1; x++) {
        grid[5][x] = '#';
      }

      grid[doorY][doorX] = 'D';

      for (let y = 6; y <= 11; y++) carve(doorX, y);

      for (let x = Math.min(doorX, 11); x <= Math.max(doorX, 11); x++) {
        carve(x, 11);
      }

    } else if (spot.side === 'north') {
      x0 = spot.x - 2;
      y0 = 17;
      doorX = spot.x;
      doorY = 17;
      corridorX = doorX;
      corridorY = 16;

      for (let y = 18; y <= 20; y++) {
        for (let x = x0 + 1; x <= x0 + 3; x++) {
          grid[y][x] = 'R';
        }
      }

      for (let x = doorX - 1; x <= doorX + 1; x++) {
        grid[17][x] = '#';
      }

      grid[doorY][doorX] = 'D';

      for (let y = 11; y <= 16; y++) carve(doorX, y);

      for (let x = Math.min(doorX, 11); x <= Math.max(doorX, 11); x++) {
        carve(x, 11);
      }

    } else if (spot.side === 'east') {
      const cy = spot.y || 11;
      doorX = 5;
      doorY = cy;

      for (let y = cy - 1; y <= cy + 1; y++) {
        for (let x = 2; x <= 4; x++) {
          grid[y][x] = 'R';
        }
      }

      for (let y = cy - 1; y <= cy + 1; y++) {
        grid[y][5] = '#';
      }

      grid[doorY][doorX] = 'D';

      for (let x = 6; x <= 11; x++) carve(x, cy);

    } else {
      const cy = spot.y || 11;
      doorX = 17;
      doorY = cy;

      for (let y = cy - 1; y <= cy + 1; y++) {
        for (let x = 18; x <= 20; x++) {
          grid[y][x] = 'R';
        }
      }

      for (let y = cy - 1; y <= cy + 1; y++) {
        grid[y][17] = '#';
      }

      grid[doorY][doorX] = 'D';

      for (let x = 11; x <= 16; x++) carve(x, cy);
    }

    const roomId = `room-${index + 1}`;
    const cells = [];

    if (spot.side === 'south') {
      for (let y = 2; y <= 4; y++) {
        for (let x = spot.x - 1; x <= spot.x + 1; x++) {
          cells.push({ x, y });
        }
      }
    } else if (spot.side === 'north') {
      for (let y = 18; y <= 20; y++) {
        for (let x = spot.x - 1; x <= spot.x + 1; x++) {
          cells.push({ x, y });
        }
      }
    } else if (spot.side === 'east') {
      const cy = spot.y || 11;
      for (let y = cy - 1; y <= cy + 1; y++) {
        for (let x = 2; x <= 4; x++) {
          cells.push({ x, y });
        }
      }
    } else {
      const cy = spot.y || 11;
      for (let y = cy - 1; y <= cy + 1; y++) {
        for (let x = 18; x <= 20; x++) {
          cells.push({ x, y });
        }
      }
    }

    roomCells.push({ roomId, cells });

    doors.push({
      id: `door-${index + 1}`,
      roomId,
      x: doorX,
      y: doorY,
      name: spot.name,
      opened: false
    });
  });

  return {
    layout: grid.map(row => row.join('')),
    doors,
    roomCells,
    signature: chosen.map(s => s.id).sort().join('|')
  };
}

function createMap(room) {
  const map = buildMaze(room.settings, room.lastMapSignature || '');
  room.maze = map.layout;
  room.doors = map.doors;
  room.roomCells = map.roomCells;
  room.lastMapSignature = map.signature;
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
    settings: room.settings,

    maze: {
      layout: room.maze,
      doors: room.doors.map(d => ({
        id: d.id,
        roomId: d.roomId,
        x: d.x,
        y: d.y,
        name: d.name,
        opened: d.opened
      }))
    }
  };
}

function publicRooms() {
  return [...rooms.values()]
    .filter(r => r.phase === 'waiting' && r.players.size < MAX_PLAYERS)
    .map(r => ({
      code: r.code,
      name: r.name,
      playerCount: r.players.size,
      capacity: MAX_PLAYERS,
      hostName: r.players.get(r.hostId)?.name || 'میزبان'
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
  return room.doors.find(d => d.x === x && d.y === y);
}

function isWalkable(room, x, y, isSeeker) {
  if (x < 0 || y < 0 || x >= SIZE || y >= SIZE) return false;

  const tile = room.maze[y][x];

  if (tile === '#') return false;

  if (tile === 'D') {
    const door = isDoorAt(room, x, y);
    return !!door && (isSeeker ? door.opened : true);
  }

  if (tile === 'R') {
    const group = room.roomCells.find(r =>
      r.cells.some(c => c.x === x && c.y === y)
    );

    if (!group) return false;

    const door = room.doors.find(d => d.roomId === group.roomId);
    return !!door && (isSeeker ? door.opened : true);
  }

  return tile === '.';
}

function randomCell(room, except = []) {
  const available = [];

  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      if (room.maze[y][x] !== '.') continue;
      if (!except.some(p => p.x === x && p.y === y)) {
        available.push({ x, y });
      }
    }
  }

  return available.length
    ? available[Math.floor(Math.random() * available.length)]
    : { x: 11, y: 11 };
}

function resetDoors(room) {
  room.doors.forEach(d => {
    d.opened = false;
  });
  room.challenges.clear();
}

const QUESTION_BANK = {
  animals: [
    {
      q: 'کدام حیوان پستاندار تخم‌گذار است؟',
      a: 'پلاتیپوس',
      options: ['پلاتیپوس', 'شیر', 'دلفین', 'اسب']
    },
    {
      q: 'کدام جانور به تغییر رنگ بدن مشهور است؟',
      a: 'آفتاب‌پرست',
      options: ['آفتاب‌پرست', 'فیل', 'گرگ', 'گورخر']
    }
  ],

  planets: [
    {
      q: 'بزرگ‌ترین سیاره منظومه شمسی کدام است؟',
      a: 'مشتری',
      options: ['مریخ', 'زمین', 'مشتری', 'زهره']
    },
    {
      q: 'کدام سیاره به سیاره سرخ معروف است؟',
      a: 'مریخ',
      options: ['مریخ', 'زحل', 'نپتون', 'عطارد']
    }
  ],

  ai: [
    {
      q: 'یادگیری ماشین بیشتر برای چه کاری استفاده می‌شود؟',
      a: 'یافتن الگو',
      options: ['یافتن الگو', 'شارژ باتری', 'ساخت فلز', 'تولید اکسیژن']
    },
    {
      q: 'کدام مورد نمونه‌ای از هوش مصنوعی است؟',
      a: 'تشخیص گفتار',
      options: ['تشخیص گفتار', 'چرخ‌دنده ساده', 'لامپ خاموش', 'خط‌کش']
    }
  ],

  geology: [
    {
      q: 'سنگی که از سردشدن مواد مذاب تشکیل می‌شود چه نام دارد؟',
      a: 'آذرین',
      options: ['آذرین', 'رسوبی', 'دگرگونی', 'آهکی']
    },
    {
      q: 'کدام لایه زمین در مرکز قرار دارد؟',
      a: 'هسته',
      options: ['پوسته', 'گوشته', 'هسته', 'جو']
    }
  ],

  football: [
    {
      q: 'هر تیم فوتبال در شروع مسابقه چند بازیکن در زمین دارد؟',
      a: '۱۱',
      options: ['۹', '۱۰', '۱۱', '۱۲']
    },
    {
      q: 'مدت زمان معمول بازی فوتبال بدون وقت اضافه چند دقیقه است؟',
      a: '۹۰',
      options: ['۶۰', '۷۵', '۹۰', '۱۲۰']
    }
  ]
};

function makeChallenge(type) {
  if (type === 'math') {
    const a = 12 + Math.floor(Math.random() * 29);
    const b = 3 + Math.floor(Math.random() * 18);
    const op = Math.random() > 0.5 ? '+' : '×';

    const answer = op === '+'
      ? a + b
      : (a % 9 + 2) * (b % 8 + 2);

    const question = op === '+'
      ? `${a} + ${b} = ؟`
      : `${a % 9 + 2} × ${b % 8 + 2} = ؟`;

    return {
      question,
      answer: String(answer),
      kind: 'text'
    };
  }

  if (type === 'visual') {
    const code = ['315', '427', '582', '641'][
      Math.floor(Math.random() * 4)
    ];

    const symbols = {
      '1': '🔵',
      '2': '🟢',
      '3': '🔺',
      '4': '🟡',
      '5': '⭐',
      '6': '🟣',
      '7': '🟠',
      '8': '🔷'
    };

    const hint = `راهنما: 🔺=۳، 🔵=۱، ⭐=۵. نمادها را به همان ترتیب بخوان: 🔵 🔺 ⭐`;

    return {
      question: hint,
      answer: '135',
      kind: 'visual',
      visual: true
    };
  }

  const bank = QUESTION_BANK[type] || QUESTION_BANK.animals;
  const item = bank[Math.floor(Math.random() * bank.length)];

  return {
    question: item.q,
    answer: item.a,
    options: item.options,
    kind: 'choice'
  };
}

function requestDoor(socket, data = {}, callback) {
  const room = rooms.get(socket.data.roomCode);

  if (!room || room.phase !== 'searching') {
    return safeCallback(callback, {
      ok: false,
      error: 'فقط در زمان جست‌وجو می‌توانی معمای در را حل کنی.'
    });
  }

  if (socket.id !== room.seekerId) {
    return safeCallback(callback, {
      ok: false,
      error: 'مخفی‌شونده برای ورود به اتاق نیازی به حل معما ندارد؛ فقط جست‌وجوگر باید معما را حل کند.'
    });
  }

  const player = room.players.get(socket.id);

  if (!player?.pos) {
    return safeCallback(callback, {
      ok: false,
      error: 'موقعیت بازیکن مشخص نیست.'
    });
  }

  const door = isDoorAt(room, Number(data.x), Number(data.y));

  if (!door) {
    return safeCallback(callback, {
      ok: false,
      error: 'این در معتبر نیست.'
    });
  }

  if (door.opened) {
    return safeCallback(callback, {
      ok: false,
      error: 'این در قبلاً برای جست‌وجوگر باز شده است.'
    });
  }

  if (
    Math.abs(player.pos.x - door.x) +
    Math.abs(player.pos.y - door.y) !== 1
  ) {
    return safeCallback(callback, {
      ok: false,
      error: 'برای حل معما باید کنار در بایستی.'
    });
  }

  const existing = [...room.challenges.values()].find(c =>
    c.playerId === socket.id && c.expiresAt > Date.now()
  );

  if (existing) {
    return safeCallback(callback, {
      ok: false,
      error: 'ابتدا معمای قبلی را پاسخ بده.'
    });
  }

  const puzzle = makeChallenge(room.settings.puzzleType);
  const id = crypto.randomBytes(8).toString('hex');

  room.challenges.set(id, {
    id,
    playerId: socket.id,
    doorId: door.id,
    answer: puzzle.answer,
    attempts: 0,
    expiresAt: Date.now() + 45000
  });

  socket.emit('maze:door:challenge', {
    id,
    doorId: door.id,
    doorName: door.name,
    type: room.settings.puzzleType,
    question: puzzle.question,
    options: puzzle.options || null,
    visual: !!puzzle.visual,
    expiresIn: 45
  });

  safeCallback(callback, { ok: true });
}

function answerDoor(socket, data = {}, callback) {
  const room = rooms.get(socket.data.roomCode);

  if (
    !room ||
    room.phase !== 'searching' ||
    socket.id !== room.seekerId
  ) {
    return safeCallback(callback, {
      ok: false,
      error: 'فقط جست‌وجوگر در زمان جست‌وجو می‌تواند معما را پاسخ دهد.'
    });
  }

  const challenge = room.challenges.get(String(data.challengeId || ''));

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
      error: 'زمان پاسخ‌گویی تمام شد.'
    });
  }

  const answer = cleanText(data.answer, 40)
    .replace(/[۰-۹]/g, d => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)))
    .replace(/[٠-٩]/g, d => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
    .toLocaleLowerCase('fa');

  const expected = String(challenge.answer)
    .replace(/[۰-۹]/g, d => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)))
    .replace(/[٠-٩]/g, d => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
    .toLocaleLowerCase('fa');

  if (answer !== expected) {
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
      error: 'پاسخ درست نیست. دوباره تلاش کن.',
      attemptsLeft: 3 - challenge.attempts
    });
  }

  const door = room.doors.find(d => d.id === challenge.doorId);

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
    message: 'در برای جست‌وجوگر باز شد!'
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
  createMap(room);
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
    player.pos = randomCell(room, used);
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
        .filter(p => p.id !== room.seekerId);

      room.nextSeekerId = candidates.length
        ? candidates[Math.floor(Math.random() * candidates.length)].id
        : null;

      room.phase = 'roundEnd';

      io.to(room.code).emit('round:timeout', {
        nextSeekerId: room.nextSeekerId
      });

      emitRoom(room);
    });
  });
}

function leaveRoom(socket, notify) {
  const code = socket.data.roomCode;
  const room = rooms.get(code);

  if (!room) return;

  const leaving = room.players.get(socket.id);
  const wasSeeker = room.seekerId === socket.id;

  room.players.delete(socket.id);

  for (const [id, c] of room.challenges) {
    if (c.playerId === socket.id) room.challenges.delete(id);
  }

  socket.leave(code);
  socket.data.roomCode = null;

  if (notify) socket.emit('room:left');

  if (!room.players.size) {
    stopClock(room);
    rooms.delete(code);
    updateRoomList();
    return;
  }

  if (room.hostId === socket.id) {
    room.hostId = room.players.keys().next().value;
  }

  io.to(code).emit('chat:system', {
    text: `${leaving?.name || 'بازیکن'} از اتاق خارج شد.`
  });

  if (wasSeeker && room.phase !== 'waiting') {
    stopClock(room);
    room.phase = 'roundEnd';
    room.nextSeekerId = [...room.players.keys()][0];

    io.to(code).emit(
      'game:notice',
      'دنبال‌کننده خارج شد. میزبان می‌تواند دور بعد را شروع کند.'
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
    const roomName = cleanText(data.roomName, 30) || `اتاق ${name || 'بازی'}`;

    if (!name) {
      return safeCallback(callback, {
        ok: false,
        error: 'نام بازیکن را وارد کن.'
      });
    }

    let code;
    do {
      code = makeCode();
    } while (rooms.has(code));

    const room = {
      code,
      name: roomName,
      hostId: socket.id,
      players: new Map(),
      phase: 'waiting',
      seekerId: null,
      nextSeekerId: null,
      round: 0,
      secondsLeft: 0,
      clock: null,
      settings: { ...DEFAULT_SETTINGS },
      maze: [],
      doors: [],
      roomCells: [],
      challenges: new Map(),
      chatHistory: []
    };

    createMap(room);

    room.players.set(socket.id, {
      id: socket.id,
      name,
      ready: true,
      found: false,
      pos: null,
      lastChatAt: 0
    });

    rooms.set(code, room);
    socket.join(code);
    socket.data.roomCode = code;

    safeCallback(callback, { ok: true, code });
    emitRoom(room);
    socket.emit('chat:history', room.chatHistory);
  });

  socket.on('room:join', (data = {}, callback) => {
    const code = String(data.code || '').trim().toUpperCase();
    const name = cleanText(data.name, 18);
    const room = rooms.get(code);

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

    socket.join(code);
    socket.data.roomCode = code;

    safeCallback(callback, { ok: true, code });
    emitRoom(room);
    socket.emit('chat:history', room.chatHistory);

    io.to(code).emit('chat:system', {
      text: `${name} وارد اتاق شد.`
    });
  });

  socket.on('room:settings', (data = {}, callback) => {
    const room = rooms.get(socket.data.roomCode);

    if (!room || socket.id !== room.hostId) {
      return safeCallback(callback, {
        ok: false,
        error: 'فقط میزبان می‌تواند تنظیمات را تغییر دهد.'
      });
    }

    if (!['waiting', 'roundEnd'].includes(room.phase)) {
      return safeCallback(callback, {
        ok: false,
        error: 'تنظیمات فقط قبل از شروع یا بین دورها قابل تغییر است.'
      });
    }

    room.settings = normalizeSettings(data, room.settings);
    emitRoom(room);

    safeCallback(callback, {
      ok: true,
      settings: room.settings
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

    const text = cleanText(data.text, MAX_CHAT_LENGTH);

    if (!text) {
      return safeCallback(callback, {
        ok: false,
        error: 'پیام خالی است.'
      });
    }

    const now = Date.now();

    if (now - player.lastChatAt < 900) {
      return safeCallback(callback, {
        ok: false,
        error: 'برای پیام بعدی کمی صبر کن.'
      });
    }

    player.lastChatAt = now;

    const item = {
      name: player.name,
      text,
      time: now
    };

    room.chatHistory.push(item);

    if (room.chatHistory.length > 50) {
      room.chatHistory.shift();
    }

    io.to(room.code).emit('chat:message', item);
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

    if (!room || !['hiding', 'searching'].includes(room.phase)) return;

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

    if (!isWalkable(room, nx, ny, isSeeker)) return;

    const seeker = room.players.get(room.seekerId);

    if (
      room.phase === 'hiding' &&
      seeker?.pos &&
      seeker.pos.x === nx &&
      seeker.pos.y === ny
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

  socket.on('room:leave', () => {
    leaveRoom(socket, true);
  });

  socket.on('disconnect', () => {
    leaveRoom(socket, false);
  });
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`Hide and Seek server v4.0 listening on ${PORT}`);
});
