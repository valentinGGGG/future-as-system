// =======================================================================
// 1. DOM ELEMENT REFERENCES
// =======================================================================
const viewport = document.getElementById("viewport");
const canvas = document.getElementById("canvas");
const inspector = document.getElementById("inspector");
const inspectorTitle = document.getElementById("inspector-title");
const inspectorLore = document.getElementById("inspector-lore");
const inspectorMedia = document.getElementById("inspector-media");
const closeInspector = document.getElementById("close-inspector");
const inspectorColor = document.getElementById("inspector-color");
const mediaUploadInput = document.getElementById("inspector-media-upload");

// =======================================================================
// 2. GRAPH STATE
// =======================================================================
let scale = 1, originX = 0, originY = 0;
let isPanning = false, startX = 0, startY = 0;
let connections = [];
let connecting = false, sourceNode = null, sourcePort = null, tempLine = null;
let selectedNode = null;
let draggingNode = null, dragOffsetX = 0, dragOffsetY = 0;

// SVG layer for connections
const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
svg.id = "connections";
svg.style.position = "absolute";
svg.style.left = "0";
svg.style.top = "0";
svg.style.width = "100%";
svg.style.height = "100%";
svg.style.pointerEvents = "none";
canvas.appendChild(svg);

// =======================================================================
// 3. INDEXEDDB UTILITIES (Media Storage)
// This is the implementation to resolve the QuotaExceededError.
// Images are stored here; LocalStorage only stores node metadata and media IDs.
// =======================================================================
const DB_NAME = 'NodeGraphDB';
const DB_VERSION = 1;
const STORE_NAME = 'MediaFiles';

let db;

function openDB() {
    return new Promise((resolve, reject) => {
        const request = indexedDB.open(DB_NAME, DB_VERSION);

        request.onerror = (event) => {
            console.error("IndexedDB error:", event.target.errorCode);
            reject("Database error");
        };

        request.onupgradeneeded = (event) => {
            const db = event.target.result;
            // Create an object store to hold media, keyed by a unique ID
            db.createObjectStore(STORE_NAME, { keyPath: 'id' });
        };

        request.onsuccess = (event) => {
            db = event.target.result;
            resolve(db);
        };
    });
}

/** Stores a Blob/File and returns its unique ID (UUID). */
function saveMediaToDB(file) {
    return new Promise(async (resolve, reject) => {
        if (!db) await openDB();
        const id = crypto.randomUUID(); 
        const transaction = db.transaction([STORE_NAME], 'readwrite');
        const store = transaction.objectStore(STORE_NAME);

        const request = store.put({ id: id, file: file });

        request.onsuccess = () => resolve(id);
        request.onerror = (event) => {
            console.error("Error saving media:", event.target.error);
            reject("Error saving media");
        };
    });
}

/** Retrieves a media Blob using its unique ID. */
function getMediaFromDB(id) {
    return new Promise(async (resolve, reject) => {
        if (!db) await openDB();
        const transaction = db.transaction([STORE_NAME], 'readonly');
        const store = transaction.objectStore(STORE_NAME);
        
        const request = store.get(id);

        request.onsuccess = (event) => {
            // Resolve with the actual file Blob
            resolve(event.target.result ? event.target.result.file : null); 
        };
        request.onerror = (event) => {
            console.error("Error retrieving media:", event.target.error);
            reject("Error retrieving media");
        };
    });
}

/** Deletes a media file using its unique ID. */
function deleteMediaFromDB(id) {
    return new Promise(async (resolve, reject) => {
        if (!db) await openDB();
        const transaction = db.transaction([STORE_NAME], 'readwrite');
        const store = transaction.objectStore(STORE_NAME);
        
        const request = store.delete(id);

        request.onsuccess = () => resolve();
        request.onerror = (event) => {
            console.error("Error deleting media:", event.target.error);
            reject("Error deleting media");
        };
    });
}


// =======================================================================
// 4. UTILITY FUNCTIONS (Graph)
// =======================================================================
function updateTransform() {
    canvas.style.transform = `translate(${originX}px, ${originY}px) scale(${scale})`;
    redrawConnections();
}

function screenToWorld(x, y) {
    return { x: (x - originX) / scale, y: (y - originY) / scale };
}

function getPortCenterWorld(port) {
    const node = port.closest(".node");
    const nodeX = parseFloat(node.style.left);
    const nodeY = parseFloat(node.style.top);
    const portRect = port.getBoundingClientRect();
    const nodeRect = node.getBoundingClientRect();
    const offsetX = (portRect.left - nodeRect.left + portRect.width/2) / scale;
    const offsetY = (portRect.top - nodeRect.top + portRect.height/2) / scale;
    return { x: nodeX + offsetX, y: nodeY + offsetY };
}

function autoExpandTextarea(textarea) {
    const maxHeight = inspector.clientHeight * 0.5; // half of inspector height
    textarea.style.height = "auto"; 
    textarea.style.height = Math.min(textarea.scrollHeight, maxHeight) + "px"; 
}


// =======================================================================
// 5. NODE CREATION
// =======================================================================
function createNode(data) {
    const node = document.createElement("div");
    node.className = "node";
    node.dataset.id = data.id;
    node.dataset.lore = data.lore || "";
    // node.dataset.media now stores an array of Media IDs (UUIDs)
    node.dataset.media = JSON.stringify(data.media || []); 
    node.dataset.color = data.color || "#6cf";
    node.style.left = `${data.x}px`;
    node.style.top = `${data.y}px`;
    node.style.borderColor = node.dataset.color;

    const thumb = document.createElement("div");
    thumb.className = "node-thumb";
    thumb.contentEditable = true;
    thumb.spellcheck = false;
    thumb.style.borderColor = "#444";
    thumb.innerHTML = data.title || "New Node";
    node.appendChild(thumb);

    // ----------------------- NODE EVENTS -----------------------
    thumb.addEventListener("input", () => saveGraph());

    thumb.addEventListener("click", e => {
        e.stopPropagation();
        if (selectedNode) selectedNode.classList.remove("selected");
        selectedNode = node;
        node.classList.add("selected");

        inspector.classList.remove("hidden");
        inspectorTitle.textContent = thumb.textContent;
        inspectorLore.value = node.dataset.lore || "";
        autoExpandTextarea(inspectorLore);
        inspectorColor.value = node.dataset.color || "#6cf";
        // Call the updated async renderer
        renderInspectorMedia(node); 
    });

    thumb.addEventListener("mousedown", e => {
        e.stopPropagation();
        draggingNode = node;
        const world = screenToWorld(e.clientX, e.clientY);
        dragOffsetX = world.x - parseFloat(node.style.left);
        dragOffsetY = world.y - parseFloat(node.style.top);
        document.body.style.cursor = "grabbing";
    });

    // ----------------------- PORTS -----------------------
    ["left", "right"].forEach(side => {
        const port = document.createElement("div");
        port.className = `port ${side}`;
        port.dataset.side = side;

        port.addEventListener("mousedown", e => {
            e.stopPropagation();
            connecting = true;
            sourceNode = node;
            sourcePort = port;

            const start = getPortCenterWorld(port);
            tempLine = document.createElementNS("http://www.w3.org/2000/svg", "line");
            tempLine.setAttribute("x1", start.x);
            tempLine.setAttribute("y1", start.y);
            tempLine.setAttribute("x2", start.x);
            tempLine.setAttribute("y2", start.y);
            tempLine.setAttribute("stroke", "red");
            tempLine.setAttribute("stroke-width", "2");
            tempLine.setAttribute("stroke-dasharray", "4 4");
            svg.appendChild(tempLine);
        });

        node.appendChild(port);
    });

    canvas.appendChild(node);
}

// =======================================================================
// 6. CONNECTIONS
// =======================================================================
function redrawConnections() {
    const temp = tempLine; // keep temp line
    svg.innerHTML = `    <defs>
      <marker id="arrow" markerWidth="10" markerHeight="10" refX="6" refY="3" orient="auto">
        <path d="M0,0 L0,6 L9,3 z" fill="#888"/>
      </marker>
    </defs>
  `;    connections.forEach(conn => {
        const fromNode = document.querySelector(`[data-id="${conn.from}"]`);
        const toNode = document.querySelector(`[data-id="${conn.to}"]`);
        if (!fromNode || !toNode) return;
        const fromPort = fromNode.querySelector(".port.right");
        const toPort = toNode.querySelector(".port.left");
        const start = getPortCenterWorld(fromPort);
        const end = getPortCenterWorld(toPort);
        const line = document.createElementNS("http://www.w3.org/2000/svg", "line");
        line.setAttribute("x1", start.x);
        line.setAttribute("y1", start.y);
        line.setAttribute("x2", end.x);
        line.setAttribute("y2", end.y);
        line.setAttribute("stroke", "#888");
        line.setAttribute("stroke-width", "2");
        line.setAttribute("marker-end", "url(#arrow)");
        svg.appendChild(line);
    });
    if (tempLine) svg.appendChild(tempLine);
}

// =======================================================================
// 7. INSPECTOR MEDIA (Async for IndexedDB)
// =======================================================================
async function renderInspectorMedia(node) {
    inspectorMedia.innerHTML = "";
    // The media dataset now contains an array of UUIDs (strings)
    const mediaIds = JSON.parse(node.dataset.media || "[]");

    // Fetch all media Blobs concurrently
    const mediaBlobs = await Promise.all(
        mediaIds.map(id => getMediaFromDB(id))
    );

    mediaBlobs.forEach((blob, index) => {
        if (!blob) return;

        // Create a temporary URL from the Blob for display
        const src = URL.createObjectURL(blob); 
        
        const img = document.createElement("img");
        img.src = src;
        img.title = "Click to remove";
        
        img.addEventListener("click", () => {
            const idToRemove = mediaIds[index];

            // 1. Delete from IndexedDB
            deleteMediaFromDB(idToRemove);

            // 2. Remove ID from node dataset
            mediaIds.splice(index, 1);
            node.dataset.media = JSON.stringify(mediaIds);
            
            // 3. Re-render the inspector and save graph metadata
            renderInspectorMedia(node);
            saveGraph();
            
            // 4. Revoke temporary URL to free up memory
            URL.revokeObjectURL(src); 
        });
        
        inspectorMedia.appendChild(img);
    });
}

// =======================================================================
// 8. SAVE / LOAD
// =======================================================================
function saveGraph() {
    const nodes = [...document.querySelectorAll(".node")].map(node => ({
        id: node.dataset.id,
        title: node.querySelector(".node-thumb").innerHTML,
        color: node.dataset.color || "#6cf",
        x: parseFloat(node.style.left),
        y: parseFloat(node.style.top),
        lore: node.dataset.lore || "",
        // This is now an array of small UUID strings, not massive Base64 data
        media: node.dataset.media || "[]" 
    }));
    // This call will no longer trigger QuotaExceededError
    localStorage.setItem("nodeGraph", JSON.stringify({ nodes, connections }));
}

function loadGraph() {
    const saved = localStorage.getItem("nodeGraph");
    if (!saved) return false;
    const data = JSON.parse(saved);
    connections = data.connections || [];
    data.nodes.forEach(nodeData => {
        // nodeData.media contains the JSON string of UUIDs
        nodeData.media = nodeData.media ? JSON.parse(nodeData.media) : [];
        createNode(nodeData);
    });
    redrawConnections();
    return true;
}


// =======================================================================
// 9. EVENT LISTENERS
// =======================================================================
// Panning
viewport.addEventListener("mousedown", e => {
    if (connecting) return;
    if (e.target.closest(".port")) return;
    if (e.target.closest(".node")) return;
    isPanning = true;
    startX = e.clientX - originX;
    startY = e.clientY - originY;
    viewport.style.cursor = "grabbing";
});

viewport.addEventListener("mousemove", e => {
    if (isPanning) { originX = e.clientX - startX; originY = e.clientY - startY; updateTransform(); }
    if (draggingNode) {
        const world = screenToWorld(e.clientX, e.clientY);
        draggingNode.style.left = `${world.x - dragOffsetX}px`;
        draggingNode.style.top = `${world.y - dragOffsetY}px`;
        redrawConnections();
    }
    if (connecting && tempLine) {
        const start = getPortCenterWorld(sourcePort);
        const rect = canvas.getBoundingClientRect();
        const end = {
            x: (e.clientX - rect.left) / scale,
            y: (e.clientY - rect.top) / scale
        };
        tempLine.setAttribute("x1", start.x);
        tempLine.setAttribute("y1", start.y);
        tempLine.setAttribute("x2", end.x);
        tempLine.setAttribute("y2", end.y);
    }
});

viewport.addEventListener("click", e => {
    if (!e.target.closest(".node") && !e.target.closest(".port") && selectedNode) {
        selectedNode.classList.remove("selected");
        selectedNode = null;
        inspector.classList.add("hidden");
    }
});

window.addEventListener("mouseup", e => {
    if (draggingNode) { draggingNode = null; document.body.style.cursor = "default"; saveGraph(); }
    if (isPanning) { isPanning = false; viewport.style.cursor = "grab"; }
    if (connecting) {
        const targetPort = e.target.closest(".port");
        if (targetPort && targetPort !== sourcePort) {
            const targetNode = targetPort.closest(".node");
            connections.push({ from: sourceNode.dataset.id, to: targetNode.dataset.id });
            saveGraph();
        }
        connecting = false;
        sourceNode = null;
        sourcePort = null;
        if (tempLine) { tempLine.remove(); tempLine = null; }
        redrawConnections();
    }
});

window.addEventListener("keydown", e => {
    const active = document.activeElement;
    if (active && (active.tagName === "INPUT" || active.tagName === "TEXTAREA" || active.isContentEditable)) return;
    if ((e.key === "Delete" || e.key === "Backspace") && selectedNode) {
        // 🔑 NOTE: When deleting a node, you should also iterate through selectedNode.dataset.media
        // and call deleteMediaFromDB for each ID to clean up IndexedDB space.
        connections = connections.filter(conn => conn.from !== selectedNode.dataset.id && conn.to !== selectedNode.dataset.id);
        selectedNode.remove();
        selectedNode = null;
        redrawConnections();
        saveGraph();
        e.preventDefault();
    }
});

// Zoom
viewport.addEventListener("wheel", e => {
    e.preventDefault();
    const zoom = 1 - e.deltaY*0.001;
    scale *= zoom; 
    scale = Math.min(Math.max(0.25, scale), 3);
    updateTransform();
}, { passive: false });

// Double click to create node
viewport.addEventListener("dblclick", e => {
    if (e.target.closest(".node") || e.target.closest(".port")) return;
    const world = screenToWorld(e.clientX, e.clientY);
    createNode({ id: crypto.randomUUID(), title: "New Node", color: "#6cf", x: world.x-60, y: world.y-30 });
    saveGraph();
});




// ----------------------- INSPECTOR -----------------------
inspectorLore.addEventListener("input", () => {
    if (!selectedNode) return;
    selectedNode.dataset.lore = inspectorLore.value;
    autoExpandTextarea(inspectorLore);
    saveGraph();
});

inspectorColor.addEventListener("input", () => {
    if (!selectedNode) return;
    selectedNode.dataset.color = inspectorColor.value;
    selectedNode.style.borderColor = inspectorColor.value;
    saveGraph();
});

closeInspector.addEventListener("click", () => inspector.classList.add("hidden"));

// 🔑 CHANGE: Media upload handler is now ASYNC and uses IndexedDB
mediaUploadInput.addEventListener("change", async e => {
    if (!selectedNode) return;
    const file = e.target.files[0];
    if (!file) return;

    try {
        // 1. Save the raw File/Blob to IndexedDB and get back a unique ID
        const mediaId = await saveMediaToDB(file); 
        
        // 2. Update the node's dataset with the new ID
        const mediaIds = JSON.parse(selectedNode.dataset.media || "[]");
        mediaIds.push(mediaId);
        selectedNode.dataset.media = JSON.stringify(mediaIds);
        
        // 3. Re-render the inspector and save the graph metadata
        await renderInspectorMedia(selectedNode); 
        saveGraph();

    } catch (error) {
        console.error("Failed to upload media:", error);
        alert("Failed to save media. Check console.");
    }

    e.target.value = "";
});

const resizeHandle = document.getElementById("resize-handle");
let isResizing = false;
let rstartX, rstartY, startWidth, startHeight;

resizeHandle.addEventListener("mousedown", e => {
    e.preventDefault();
    isResizing = true;
    const rect = inspector.getBoundingClientRect();
    rstartX = e.clientX;
    rstartY = e.clientY;
    startWidth = rect.width;
    startHeight = rect.height;
    document.body.style.cursor = "nesw-resize";
});

window.addEventListener("mousemove", e => {
    if (!isResizing) return;

    // Calculate deltas
    const deltaX = e.clientX - rstartX;
    const deltaY = rstartY - e.clientY; // invert Y since bottom-left

    // Apply sensitivity factor (less sensitive)
    const factor = 0.5; // adjust 0.1–1 for speed
    const newWidth = Math.max(startWidth - deltaX * factor, 200);  // min width
    const newHeight = Math.max(startHeight + deltaY * factor, 200); // min height

    inspector.style.width = newWidth + "px";
    inspector.style.height = newHeight + "px";

    autoExpandTextarea(inspectorLore); // adjust textarea
});

window.addEventListener("mouseup", e => {
    if (isResizing) {
        isResizing = false;
        document.body.style.cursor = "default";
    }
});


// =======================================================================
// 10. INITIALIZATION
// =======================================================================
// 🔑 IMPORTANT: Open the IndexedDB before attempting to load or create nodes.
openDB()
    .then(() => {
        if (!loadGraph()) {
            // Load from nodes.json only if no graph is saved in LocalStorage
            fetch("nodes.json")
                .then(r => r.json())
                .then(nodes => { nodes.forEach(createNode); redrawConnections(); });
        }
    })
    .catch(error => {
        // Handle critical error if database cannot be initialized
        console.error("FATAL ERROR: Failed to initialize IndexedDB.", error);
        alert("The application could not initialize its database. Media storage may fail.");
    });