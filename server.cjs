const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');
const cors = require('cors');

const app = express();
const server = http.createServer(app);

// Add your deployed frontend URL (EXACT, no trailing slash!)
const allowedOrigins = [
  "https://ar-jenga-frontend-2up5.vercel.app",  // Vercel production URL
  "http://localhost:5173"                       // Local dev, optional
];

// Enable CORS for HTTP requests from frontend
app.use(cors({
  origin: allowedOrigins,
  methods: ["GET", "POST"],
}));

// Serve static files from project root
app.use(express.static(__dirname));

// Serve index.html at root
app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'index.html'));
});

// Setup Socket.IO server with CORS allowed from frontend URLs
const io = new Server(server, {
  cors: {
    origin: allowedOrigins,
    methods: ["GET", "POST"],
    credentials: true,
  },
});

let rooms = new Map(); // Store rooms

// Room class (unchanged)
class Room {
  constructor(roomId) {
    this.roomId = roomId;
    this.players = [];
    this.gameState = {};
  }
  addPlayer(socket, playerData) {
    this.players.push({ socket, playerData });
  }
  isFull() {
    return this.players.length >= 2;
  }
  getState() {
    return {
      roomId: this.roomId,
      players: this.players.map((p) => p.playerData),
      gameState: this.gameState,
    };
  }
  updateGameState(blockData) {
    this.gameState[blockData.id] = blockData;
  }
}

// Socket.IO connection events
io.on('connection', (socket) => {
  console.log('A user connected:', socket.id);

  // Create Room
  socket.on('createRoom', (playerData) => {
    const roomId = Math.random().toString(36).substring(7);
    const room = new Room(roomId);
    room.addPlayer(socket, playerData);
    rooms.set(roomId, room);

    console.log('Created room:', roomId);
    console.log('Active rooms:', Array.from(rooms.keys()));

    socket.join(roomId);
    console.log(room);
    socket.emit('roomCreated', roomId);
  });

  // Join Room
  socket.on('joinRoom', ({ roomId, playerData }) => {
    const room = rooms.get(roomId);

    if (!room) {
      socket.emit('roomError', 'Room not found');
      return;
    }

    if (room.isFull()) {
      socket.emit('roomError', 'Room is full');
      return;
    }

    console.log('Joining room:', roomId);
    room.addPlayer(socket, playerData);
    socket.join(roomId);
    socket.emit('joinedRoom', { roomId, state: room.getState() });

    // Notify other players
    socket.to(roomId).emit('playerJoined', { playerId: socket.id, playerData });
  });

  // Set Base Position
  socket.on('set-base-position', ({ roomId, position }) => {
    const room = rooms.get(roomId);
    if (!room) {
      socket.emit('roomError', 'Room not found');
      return;
    }
    const player = room.players.find((p) => p.playerData.name === socket.id);
    console.log("In set-base");
    console.log(position);
    if (player) {
      player.playerData.basePosition = position;
      console.log(`Player ${socket.id} base position set to, position`);
    }
  });

  // Player Ready
  socket.on('player-ready', ({ roomId }) => {
    const room = rooms.get(roomId);
    if (!room) {
      socket.emit('roomError', 'Room not found');
      return;
    }
    const player = room.players.find((p) => p.playerData.name === socket.id);
    if (player) {
      player.playerData.ready = true;
      console.log(`Player ${socket.id} is ready in room ${roomId}`);
    } else {
      console.warn(`Player not found in room ${roomId} for socket ${socket.id}`);
    }
    const allReady = room.players.every((p) => p.playerData.ready);
    if (allReady) {
      io.to(roomId).emit('start-game', room.getState().gameState);
      console.log(`All players are ready in room ${roomId}. Starting the game.`);
      const firstPlayerId = room.players[0].playerData.name;
      io.to(roomId).emit('turn-update', { currentTurn: firstPlayerId, roomId });
      console.log(`First turn assigned to player: ${firstPlayerId} in room ${roomId}`);
    }
  });

  // Update block and rotate turn
  socket.on('update-block', ({ roomId, blockData }) => {
    const room = rooms.get(roomId);
    if (!room) {
      console.warn(`Room not found for roomId ${roomId}`);
      return;
    }
    const player = room.players.find((p) => p.playerData.name === socket.id);
    if (!player) {
      console.warn(`Player with socket id ${socket.id} not found in room ${roomId}`);
      return;
    }
    const playerBasePosition = player.playerData.basePosition;
    if (!playerBasePosition) {
      console.warn(`Player ${socket.id} has no base position set.`);
      return;
    }
    const relativeChange = {
      id: blockData.id,
      relativePosition: {
        x: blockData.position.x - playerBasePosition.x,
        y: blockData.position.y - playerBasePosition.y,
        z: blockData.position.z - playerBasePosition.z,
      },
      quaternion: blockData.quaternion,
    };
    io.to(roomId).emit('update-block', { roomId, blockData: relativeChange });
    const currentPlayerIndex = room.players.findIndex((p) => p.playerData.name === socket.id);
    if (currentPlayerIndex !== -1) {
      const nextPlayerIndex = (currentPlayerIndex + 1) % room.players.length;
      const nextPlayerId = room.players[nextPlayerIndex].playerData.name;
      io.to(roomId).emit('turn-update', { currentTurn: nextPlayerId, roomId });
      console.log(`Turn updated: Current turn for player ${nextPlayerId} in room ${roomId}`);
    }
  });

  // Tower collapsed
  socket.on('tower-collapsed', ({ roomId, playerId }) => {
    const room = rooms.get(roomId);
    if (!room) {
      socket.emit('roomError', 'Room not found');
      return;
    }
    console.log(`Player ${playerId} caused tower collapse in room ${roomId}`);
    io.to(playerId).emit('game-result', {
      message: 'You lost! You caused the tower to collapse.',
      roomId,
      playerId,
    });
    room.players.forEach((p) => {
      if (p.socket.id !== playerId) {
        io.to(p.socket.id).emit('game-result', {
          message: 'You won! The other player caused the tower to collapse.',
          roomId,
        });
      }
    });
  });

  // Player disconnect
  socket.on('disconnect', () => {
    console.log('Player disconnected:', socket.id);
    let roomId;
    for (const [id, room] of rooms.entries()) {
      const index = room.players.findIndex((p) => p.socket.id === socket.id);
      if (index !== -1) {
        roomId = id;
        room.players.splice(index, 1);
        break;
      }
    }
    if (roomId) {
      console.log(`Player ${socket.id} left room ${roomId}`);
      if (rooms.get(roomId).players.length === 0) {
        rooms.delete(roomId);
        console.log(`Room ${roomId} has been deleted`);
      } else {
        socket.to(roomId).emit('playerDisconnected', socket.id);
      }
    }
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, '0.0.0.0', () => {
  console.log(`Server running on port ${PORT}`);
});
