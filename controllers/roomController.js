import crypto from "crypto";
import path from "path";
import { fileURLToPath } from "url";
import error from "../middlewares/error.js";

const publicDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "public");

const rooms = new Map();
let io = null;

const ALLOWED_MODES = ['1vs1', '2vs2', '3vs3', 'practica'];
const ALLOWED_DURATIONS = [120, 300, 600];

function generateRoomId() {
    return crypto.randomBytes(3).toString('hex');
}

function getMaxPlayers(mode) {
    switch(mode) {
        case '1vs1':
            return 2;
        case '2vs2':
            return 4;
        case '3vs3':
            return 6;
        case 'practica':
            return null;
        default:
            return 2;
    }
}

function broadcastRoomList() {
    if (io) {
        const allRooms = roomController.getAllRooms();
        io.emit('rooms-updated', allRooms);
    }
}

const roomController = {
    createRoom: async (req, res) => {
        try {
            const { private: isPrivate, duration, mode, ball, hostCountry } = req.body;
            const roomId = generateRoomId();
            // Anyone can create rooms now and these values reach every lobby,
            // so only accept known values
            const roomData = {
                id: roomId,
                private: isPrivate === 'on',
                duration: ALLOWED_DURATIONS.includes(parseInt(duration)) ? parseInt(duration) : 120,
                mode: ALLOWED_MODES.includes(mode) ? mode : '1vs1',
                ball: /^texture-\d{1,2}$/.test(ball) ? ball : 'texture-1',
                hostCountry: /^[a-z]{2}$/i.test(hostCountry) ? hostCountry.toLowerCase() : null,
                createdAt: Date.now(),
                players: [],
                teamNames: { team1: 'Equipo A', team2: 'Equipo B' }
            };
            rooms.set(roomId, roomData);
            broadcastRoomList();
            res.redirect(`/room/${roomId}`);
        } catch (err) {
            error.c500(req, res, err);
        }
    },

    getRoom: async (req, res) => {
        try {
            const { id } = req.params;

            if (!rooms.has(id)) {
                // 404.html shows the "room not found" text on /room/* and an
                // optional ?reason= (e.g. the host closed the room)
                return res.status(404).sendFile(path.join(publicDir, "404.html"));
            }
            const room = rooms.get(id);

            const maxPlayers = getMaxPlayers(room.mode);

            if (maxPlayers !== null && room.players.length >= maxPlayers) {
                const params = new URLSearchParams({
                    title: 'Sala llena',
                    reason: 'Esta sala ya alcanzó su capacidad máxima de jugadores.'
                });
                return res.redirect(`/404.html?${params}`);
            }

            res.sendFile(path.join(publicDir, "room.html"));
        } catch (err) {
            error.c500(req, res, err);
        }
    },

    getRoomData: (roomId) => {
        return rooms.get(roomId);
    },

    deleteRoom: (roomId) => {
        rooms.delete(roomId);
    },

    updateRoomPlayers: (roomId, players) => {
        const room = rooms.get(roomId);
        if (room) {
            room.players = players;
            rooms.set(roomId, room);
        }
    },

    updateTeamName: (roomId, team, name) => {
        const room = rooms.get(roomId);
        if (room && room.teamNames) {
            room.teamNames[team] = name;
            rooms.set(roomId, room);
        }
    },

    getAllRooms: () => {
        const allRooms = [];
        rooms.forEach((room, id) => {
            if (!room.private) {
                allRooms.push({
                    id: room.id,
                    mode: room.mode,
                    duration: room.duration,
                    ball: room.ball,
                    hostCountry: room.hostCountry,
                    playerCount: room.players.length,
                    maxPlayers: getMaxPlayers(room.mode),
                    createdAt: room.createdAt
                });
            }
        });
        return allRooms;
    },

    getMaxPlayers: getMaxPlayers,

    setIO: (ioInstance) => {
        io = ioInstance;
    }
}

export default roomController;
