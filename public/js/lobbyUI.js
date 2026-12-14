// The Lobby Durable Object sends the public room list on connect and on every change.
// SocketClient reconnects by itself and the list is sent again each time.
const socket = new SocketClient('/ws/lobby');

socket.on('rooms-updated', (rooms) => {
    updateRoomList(rooms);
});

// A close the client will not retry (lobby full, protocol mismatch, ...) must not look like an empty lobby.
// Classic scripts share one global scope: reuse SocketClient's codes, never redeclare them here.
socket.on('disconnect', (code) => {
    if (!SocketClient.NO_RETRY_CODES.has(code)) return;
    const roomsContainer = document.getElementById('rooms');
    if (!roomsContainer) return;
    const message = document.createElement('p');
    message.className = 'text-center';
    message.textContent = 'No se pudo cargar la lista de salas. Recargá la página.';
    roomsContainer.replaceChildren(message);
});

// Detect host country for P2P room creation
async function detectHostCountry() {
    try {
        const response = await fetch('/api/geo');
        if (response.ok) {
            const data = await response.json();
            const hostCountryInput = document.getElementById('hostCountry');
            if (hostCountryInput && data.country_code) {
                hostCountryInput.value = data.country_code.toLowerCase();
            }
        }
    } catch (e) {
        console.log('Could not detect country:', e);
    }
}
detectHostCountry();

// Nickname: persisted in localStorage, required to create or join a room
const nicknameInput = document.getElementById('nicknameInput');
const nicknameError = document.getElementById('nicknameError');

function showNicknameError(message) {
    if (!nicknameError) return;
    nicknameError.textContent = message;
    nicknameError.classList.add('text-danger');
    nicknameError.style.display = message ? '' : 'none';
}

// Saves the nickname and returns true when it is valid
function commitNickname() {
    if (!nicknameInput) return false;
    if (!window.Nickname.isValid(nicknameInput.value)) {
        showNicknameError(window.Nickname.RULES_MESSAGE);
        nicknameInput.focus();
        return false;
    }
    nicknameInput.value = window.Nickname.set(nicknameInput.value);
    showNicknameError('');
    return true;
}

if (nicknameInput) {
    nicknameInput.value = window.Nickname.get();
    nicknameInput.addEventListener('input', () => showNicknameError(''));
}

const createRoomForm = document.getElementById('createRoomForm');
if (createRoomForm) {
    createRoomForm.addEventListener('submit', (e) => {
        if (!commitNickname()) e.preventDefault();
    });
}

// Ball selector functionality
document.addEventListener('DOMContentLoaded', () => {
    const ballSelector = document.querySelector('.ball-selector');
    const ballDisplay = document.querySelector('.ball-selector-display');
    const ballDropdown = document.querySelector('.ball-selector-dropdown');
    const ballInput = document.getElementById('selectBall');
    const displayOption = document.querySelector('.ball-selector-display .ball-option');
    
    if (!ballSelector || !ballDisplay || !ballDropdown || !ballInput || !displayOption) return;
    
    // Toggle dropdown
    ballDisplay.addEventListener('click', (e) => {
        e.stopPropagation();
        ballSelector.classList.toggle('open');
    });
    
    // Select ball option from dropdown
    const dropdownOptions = ballDropdown.querySelectorAll('.ball-option');
    dropdownOptions.forEach(option => {
        option.addEventListener('click', (e) => {
            e.stopPropagation();
            const selectedBall = option.getAttribute('data-ball');
            
            // Update hidden input
            ballInput.value = selectedBall;
            
            // Update display option
            displayOption.setAttribute('data-ball', selectedBall);
            displayOption.className = 'ball-option ball-selected';
            displayOption.setAttribute('data-ball', selectedBall);
            
            // Close dropdown
            ballSelector.classList.remove('open');
        });
    });
    
    // Close dropdown when clicking outside
    document.addEventListener('click', (e) => {
        if (!ballSelector.contains(e.target)) {
            ballSelector.classList.remove('open');
        }
    });
});

function updateRoomList(rooms) {
    const roomsContainer = document.getElementById('rooms');
    
    if (!rooms || rooms.length === 0) {
        roomsContainer.innerHTML = '<p class="text-center">No hay salas disponibles</p>';
        return;
    }

    roomsContainer.innerHTML = '';
    
    rooms.forEach(room => {
        const roomCard = createRoomCard(room);
        roomsContainer.appendChild(roomCard);
    });
}

function createRoomCard(room) {
    const card = document.createElement('div');
    card.className = 'room-card';
    
    const isFull = room.maxPlayers && room.playerCount >= room.maxPlayers;
    
    if (isFull) {
        card.classList.add('room-full');
    } else {
        card.onclick = () => {
            if (commitNickname()) window.location.href = `/room/${room.id}`;
        };
    }
    
    const header = document.createElement('div');
    header.className = 'room-card-header';
    
    const roomId = document.createElement('span');
    roomId.className = 'room-id';
    roomId.title = 'ID de la sala';
    roomId.textContent = `#${room.id.toString().toUpperCase()}`;
    
    const playerCount = document.createElement('span');
    playerCount.className = 'room-players';
    playerCount.title = 'Jugadores en la sala';
    const maxPlayersText = room.maxPlayers ? `/${room.maxPlayers}` : '';
    playerCount.innerHTML = `<i class="bi bi-people-fill"></i> ${room.playerCount}${maxPlayersText}`;
    
    if (isFull) {
        playerCount.innerHTML += ' <span class="room-full-badge">LLENA</span>';
    }
    
    header.appendChild(roomId);
    
    header.appendChild(playerCount);
    // Host country flag
    if (room.hostCountry) {
        const flag = document.createElement('span');
        flag.className = 'room-flag';
        flag.innerHTML = `<span class="fi fi-${room.hostCountry.toLowerCase()}"></span>`;
        flag.title = `Host: ${room.hostCountry.toUpperCase()}`;
        header.appendChild(flag);
    }
    
    const info = document.createElement('div');
    info.className = 'room-card-info';
    
    const mode = document.createElement('span');
    mode.className = 'room-mode';
    mode.title = 'Modo de juego';
    mode.innerHTML = `<i class="bi bi-joystick"> </i> ${room.mode}`;
    
    const duration = document.createElement('span');
    duration.className = 'room-duration';
    duration.title = 'Duración de la partida';
    const minutes = Math.floor(room.duration / 60);
    duration.innerHTML = `<i class="bi bi-clock"></i> ${minutes}m`;
    
    const ball = document.createElement('span');
    ball.className = 'room-ball';
    ball.title = 'Pelota seleccionada';
    ball.innerHTML = `<span class="ball-option" data-ball="${room.ball}"></span>`;
    
    info.appendChild(mode);
    info.appendChild(duration);
    info.appendChild(ball);
    
    card.appendChild(header);
    card.appendChild(info);
    
    return card;
}
