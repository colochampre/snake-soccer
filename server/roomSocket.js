import roomController from "../controllers/roomController.js";

const NICKNAME_RULES_MESSAGE = 'El apodo debe tener entre 2 y 16 caracteres: letras, números, espacios, _ o -.';

// Returns the cleaned nickname, or null when it is not valid
function normalizeNickname(raw) {
    if (typeof raw !== 'string') return null;
    const nickname = raw.replace(/\s+/g, ' ').trim();
    if (nickname.length < 2 || nickname.length > 16) return null;
    if (!/^[\p{L}\p{N} _-]+$/u.test(nickname)) return null;
    return nickname;
}

function getMinPlayersPerTeam(mode) {
    if (mode === '2vs2') return 2;
    if (mode === '3vs3') return 3;
    return 1;
}

function getMaxPlayersPerTeam(mode) {
    if (mode === '2vs2') return 2;
    if (mode === '3vs3') return 3;
    return 1;
}

function generateVibrantColor() {
    const hue = Math.floor(Math.random() * 360);
    const saturation = 65 + Math.floor(Math.random() * 35);
    const lightness = 45 + Math.floor(Math.random() * 25);
    const h = hue / 360, s = saturation / 100, l = lightness / 100;
    const a = s * Math.min(l, 1 - l);
    const f = (n) => {
        const k = (n + h * 12) % 12;
        return Math.round((l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1))) * 255);
    };
    return '#' + [f(0), f(8), f(4)].map(v => v.toString(16).padStart(2, '0')).join('');
}

function assignTeam(room) {
    if (room.mode === 'practica') return null;
    const t1 = room.players.filter(p => p.team === 'team1').length;
    const t2 = room.players.filter(p => p.team === 'team2').length;
    return t1 <= t2 ? 'team1' : 'team2';
}

function getTeamColor(team) {
    if (team === 'team1') return 'team1';
    if (team === 'team2') return 'team2';
    return 'default';
}

function canStartGame(room) {
    if (room.players.length === 0) return false;
    const allReady = room.players.every(p => p.isReady);
    if (!allReady) return false;
    if (room.mode === 'practica') return room.players.some(p => p.role === 'player');
    const min = getMinPlayersPerTeam(room.mode);
    const t1 = room.players.filter(p => p.team === 'team1').length;
    const t2 = room.players.filter(p => p.team === 'team2').length;
    return t1 >= min && t2 >= min;
}

export function setupRoomSocket(io) {
    function broadcastRoomList() {
        const rooms = roomController.getAllRooms();
        io.emit('rooms-updated', rooms);
    }

    io.on('connection', (socket) => {
        console.log('Usuario conectado:', socket.id);

        socket.emit('rooms-updated', roomController.getAllRooms());

        socket.on('join-room', ({ roomId, username: rawUsername } = {}) => {
            const room = roomController.getRoomData(roomId);

            if (!room) {
                socket.emit('error', { message: 'Sala no encontrada', redirect: true });
                return;
            }

            const nickname = normalizeNickname(rawUsername);
            if (!nickname) {
                socket.emit('error', { code: 'invalid-nickname', message: NICKNAME_RULES_MESSAGE });
                return;
            }
            const username = nickname;

            let preservedTeam = undefined;
            let preservedRole = undefined;
            const takenKey = username.toLowerCase();

            // One entry per socket: a second join-room from the same socket with
            // another name must not leave a duplicate player behind
            const sameSocketIndex = room.players.findIndex(
                p => p.id === socket.id && p.username.toLowerCase() !== takenKey
            );
            if (sameSocketIndex !== -1) {
                room.players.splice(sameSocketIndex, 1);
            }
            const existingIndex = room.players.findIndex(p => p.username.toLowerCase() === takenKey);
            // A name is only reusable by the same socket or by a stale entry
            // whose socket is gone (page refresh before the disconnect event)
            if (existingIndex !== -1
                && room.players[existingIndex].id !== socket.id
                && io.sockets.sockets.has(room.players[existingIndex].id)) {
                socket.emit('error', { code: 'nickname-taken', message: 'Ese apodo ya está en uso en esta sala. Elige otro.' });
                return;
            }
            if (existingIndex !== -1) {
                preservedTeam = room.players[existingIndex].team;
                preservedRole = room.players[existingIndex].role;
                room.players.splice(existingIndex, 1);
            }

            socket.join(roomId);

            const team = preservedTeam !== undefined ? preservedTeam : assignTeam(room);
            const color = room.mode === 'practica' ? generateVibrantColor() : getTeamColor(team);
            const isReady = room.mode === 'practica';
            const role = preservedRole !== undefined ? preservedRole : 'player';
            const player = { id: socket.id, username, team, color, isReady, role };
            room.players.push(player);
            roomController.updateRoomPlayers(roomId, room.players);

            const canStart = canStartGame(room);
            socket.emit('room-joined', { 
                player, 
                players: room.players, 
                room, 
                canStart,
                p2pGameActive: !!room.p2pGameActive,
                hostId: room.players[0]?.id
            });
            socket.to(roomId).emit('lobby-updated', { players: room.players, canStart, teamNames: room.teamNames });

            broadcastRoomList();
            console.log(`${player.username} se unió a la sala ${roomId} (${team || 'practica'})`);

            // If P2P game is already active, add player to existing game
            if (room.p2pGameActive) {
                // Notify the new player to join the existing P2P game
                socket.emit('p2p-join-active-game', {
                    hostId: room.players[0]?.id,
                    players: room.players,
                    roomConfig: {
                        duration: room.duration,
                        mode: room.mode,
                        teamNames: room.teamNames
                    }
                });
            } else if (canStart) {
                const startGame = () => {
                    const hostId = room.players[0]?.id;
                    if (hostId) {
                        room.p2pGameActive = true;
                        room.p2pHostId = hostId; // Track the original host
                        io.to(roomId).emit('p2p-start-game', {
                            hostId,
                            players: room.players,
                            roomConfig: {
                                duration: room.duration,
                                mode: room.mode,
                                teamNames: room.teamNames
                            }
                        });
                    }
                };

                // In practice mode, add 1 second delay for auto-start
                if (room.mode === 'practica') {
                    setTimeout(startGame, 1000);
                } else {
                    startGame();
                }
            }
        });

        socket.on('switch-team', ({ roomId }) => {
            const room = roomController.getRoomData(roomId);
            if (!room || room.mode === 'practica') return;

            const player = room.players.find(p => p.id === socket.id);
            if (!player || player.isReady) return;

            const targetTeam = player.team === 'team1' ? 'team2' : 'team1';
            const targetCount = room.players.filter(p => p.team === targetTeam).length;
            if (targetCount >= getMaxPlayersPerTeam(room.mode)) return;

            player.team = targetTeam;
            player.color = getTeamColor(targetTeam);
            roomController.updateRoomPlayers(roomId, room.players);

            const canStart = canStartGame(room);
            io.to(roomId).emit('lobby-updated', { players: room.players, canStart, teamNames: room.teamNames });
        });

        socket.on('player-ready', ({ roomId }) => {
            const room = roomController.getRoomData(roomId);
            if (!room) return;

            // If P2P game is already active, don't allow ready toggle - just add player to game
            if (room.p2pGameActive) {
                // Player is joining an active game, send them to join
                socket.emit('p2p-join-active-game', {
                    hostId: room.players[0]?.id,
                    players: room.players,
                    roomConfig: {
                        duration: room.duration,
                        mode: room.mode,
                        teamNames: room.teamNames
                    }
                });
                return;
            }

            const player = room.players.find(p => p.id === socket.id);
            if (!player) return;

            player.isReady = !player.isReady;
            roomController.updateRoomPlayers(roomId, room.players);

            const canStart = canStartGame(room);
            io.to(roomId).emit('lobby-updated', { players: room.players, canStart, teamNames: room.teamNames });

            if (canStart) {
                // The host browser runs the match: tell everyone to start
                const hostId = room.players[0]?.id;
                if (hostId) {
                    room.p2pGameActive = true;
                    room.p2pHostId = hostId; // Track the original host
                    io.to(roomId).emit('p2p-start-game', {
                        hostId,
                        players: room.players,
                        roomConfig: {
                            duration: room.duration,
                            mode: room.mode,
                            teamNames: room.teamNames
                        }
                    });
                }
            }
        });

        socket.on('leave-room', (roomId) => {
            const room = roomController.getRoomData(roomId);
            if (room) {
                const playerIndex = room.players.findIndex(p => p.id === socket.id);
                if (playerIndex !== -1) {
                    const wasHost = playerIndex === 0;
                    
                    room.players.splice(playerIndex, 1);
                    roomController.updateRoomPlayers(roomId, room.players);

                    // In P2P mode during active game
                    if (room.p2pGameActive) {
                        const wasP2PHost = socket.id === room.p2pHostId;
                        if (wasP2PHost) {
                            // Host left - close the room and kick all players
                            room.p2pGameActive = false;
                            room.p2pHostId = null;
                            socket.to(roomId).emit('p2p-room-closed', {
                                reason: 'El host se ha desconectado. La sala ha sido cerrada.'
                            });
                            // Clear all remaining players and delete room
                            room.players = [];
                            roomController.deleteRoom(roomId);
                            broadcastRoomList();
                            socket.leave(roomId);
                            return; // Exit early, room is deleted
                        } else {
                            // Client left, just notify host to remove their snake
                            socket.to(roomId).emit('p2p-player-left', {
                                playerId: socket.id
                            });
                        }
                    }

                    const canStart = canStartGame(room);
                    socket.to(roomId).emit('lobby-updated', { players: room.players, canStart, teamNames: room.teamNames });

                    if (room.players.length === 0) {
                        roomController.deleteRoom(roomId);
                        console.log(`Sala ${roomId} eliminada (sin jugadores)`);
                    }

                    broadcastRoomList();
                }
            }
            socket.leave(roomId);
        });

        socket.on('disconnect', () => {
            console.log('Usuario desconectado:', socket.id);

            const rooms = io.sockets.adapter.rooms;
            rooms.forEach((_, roomId) => {
                const room = roomController.getRoomData(roomId);
                if (room) {
                    const playerIndex = room.players.findIndex(p => p.id === socket.id);
                    if (playerIndex !== -1) {
                        const wasHost = playerIndex === 0;
                        
                        room.players.splice(playerIndex, 1);
                        roomController.updateRoomPlayers(roomId, room.players);

                        // In P2P mode during active game
                        if (room.p2pGameActive) {
                            const wasP2PHost = socket.id === room.p2pHostId;
                            if (wasP2PHost) {
                                // Host disconnected - close the room and kick all players
                                room.p2pGameActive = false;
                                room.p2pHostId = null;
                                io.to(roomId).emit('p2p-room-closed', {
                                    reason: 'El host se ha desconectado. La sala ha sido cerrada.'
                                });
                                // Clear all remaining players and delete room
                                room.players = [];
                                roomController.deleteRoom(roomId);
                                broadcastRoomList();
                                return; // Exit early, room is deleted
                            } else {
                                // Client disconnected, just notify host to remove their snake
                                io.to(roomId).emit('p2p-player-left', {
                                    playerId: socket.id
                                });
                            }
                        }

                        // Notify peers about disconnection for WebRTC cleanup
                        io.to(roomId).emit('peer-disconnected', { peerId: socket.id });

                        const canStart = canStartGame(room);
                        io.to(roomId).emit('lobby-updated', { players: room.players, canStart, teamNames: room.teamNames });

                        if (room.players.length === 0) {
                            roomController.deleteRoom(roomId);
                        }

                        broadcastRoomList();
                    }
                }
            });
        });

        socket.on('set-team-name', ({ roomId, team, name }) => {
            const room = roomController.getRoomData(roomId);
            if (!room || !['team1', 'team2'].includes(team)) return;

            const teamPlayers = room.players.filter(p => p.team === team);
            if (teamPlayers.length === 0 || teamPlayers[0].id !== socket.id) return;

            const cleanName = String(name).trim().slice(0, 20);
            if (!cleanName) return;

            roomController.updateTeamName(roomId, team, cleanName);

            const canStart = canStartGame(room);
            io.to(roomId).emit('lobby-updated', { players: room.players, canStart, teamNames: room.teamNames });
        });

        // === WebRTC Signaling for P2P ===
        
        // Client requests P2P connection to host
        socket.on('rtc-request-connection', ({ roomId, hostId } = {}) => {
            // Never trust a client-sent name here: use the one validated in join-room,
            // and only relay between two members of the same room
            const room = roomController.getRoomData(roomId);
            if (!room) return;
            const requester = room.players.find(p => p.id === socket.id);
            const host = room.players.find(p => p.id === hostId);
            if (!requester || !host) return;

            console.log(`[WebRTC] ${requester.username} requesting P2P connection to host ${hostId}`);
            io.to(hostId).emit('rtc-request-connection', {
                peerId: socket.id,
                username: requester.username
            });
        });

        // Host sends offer to peer
        socket.on('rtc-offer', ({ targetId, offer }) => {
            io.to(targetId).emit('rtc-offer', {
                fromId: socket.id,
                offer
            });
        });

        // Peer sends answer to host
        socket.on('rtc-answer', ({ targetId, answer }) => {
            io.to(targetId).emit('rtc-answer', {
                fromId: socket.id,
                answer
            });
        });

        // ICE candidate exchange
        socket.on('rtc-ice-candidate', ({ targetId, candidate }) => {
            io.to(targetId).emit('rtc-ice-candidate', {
                fromId: socket.id,
                candidate
            });
        });

        // P2P game over: the host already showed the summary to every peer,
        // the server only needs to release the room
        socket.on('p2p-game-over', ({ roomId }) => {
            const room = roomController.getRoomData(roomId);
            if (!room) return;

            room.p2pGameActive = false;
            room.p2pHostId = null;
        });
    });
}
