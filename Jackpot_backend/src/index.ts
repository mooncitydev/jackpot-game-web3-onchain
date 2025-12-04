import express, { Request, Response } from 'express';
import http from 'http';
import bodyParser from 'body-parser';
import cors from 'cors';
import { Connection, PublicKey } from '@solana/web3.js';
import { Server } from 'socket.io';
import { addMessageIx, getLastMsgIx, getLastPdaIx, getResult, performTx } from './script';
import dotenv from 'dotenv';

// Load environment variables
dotenv.config();

// Configuration
const SOLANA_NETWORK = process.env.SOLANA_NETWORK || "https://api.devnet.solana.com";
export const solConnection = new Connection(SOLANA_NETWORK, "confirmed");
export const PROGRAM_ID = process.env.PROGRAM_ID || "E13jNxzoQbUuyaZ9rYJUdRAirYZKU75NJNRV9CHdDhHE";

const app = express();
const port = process.env.PORT || 3002;

// Middleware
app.use(cors({
  origin: process.env.CORS_ORIGIN || "*",
  methods: ["GET", "POST"]
}));
app.use(bodyParser.json());
app.use(bodyParser.urlencoded({ extended: true }));

// Health check endpoint
app.get('/health', (_req: Request, res: Response) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

// Socket.IO setup
let activeConnections = 0;
const server = http.createServer(app);
const io = new Server(server, {
  cors: {
    origin: process.env.CORS_ORIGIN || "*",
    methods: ["GET", "POST"]
  }
});

io.on('connection', (socket) => {
  console.log(`New connection established: ${socket.id}`);
  activeConnections++;
  io.emit("connectionUpdated", activeConnections);
  
  socket.on('disconnect', () => {
    console.log(`Connection closed: ${socket.id}`);
    activeConnections--;
    io.emit("connectionUpdated", activeConnections);
  });
});

app.post('/writeMessage', async (req: Request, res: Response) => {
  try {
    const { user, msg } = req.body;

    if (!user || !msg) {
      return res.status(400).json({ error: 'Missing required fields: user and msg' });
    }

    const timestamp = new Date().getTime();
    const existingMessages = await getLastMsgIx() || [];
    const messageAdded = await addMessageIx(user, msg);
    
    const newMessage = {
      user_name: user,
      message: msg,
      timestamp: timestamp,
    };

    const updatedMessages = [newMessage, ...existingMessages];
    
    // Broadcast to all connected clients
    io.emit("chatUpdated", updatedMessages);

    return res.json(updatedMessages);
  } catch (error) {
    console.error('Error in writeMessage:', error);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

app.get('/getMessage', async (_req: Request, res: Response) => {
  try {
    const messages = await getLastMsgIx();
    return res.json(messages || []);
  } catch (error) {
    console.error('Error in getMessage:', error);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

app.post('/createGame', async (req: Request, res: Response) => {
  try {
    const { txId } = req.body;

    if (!txId) {
      return res.status(400).json({ error: 'Missing required field: txId' });
    }

    console.log('Creating game with transaction:', txId);
    const result = await performTx(txId, io);
    
    if (result) {
      return res.json({ success: true });
    } else {
      return res.status(500).json({ error: 'Failed to process transaction' });
    }
  } catch (error) {
    console.error('Error in createGame:', error);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

app.post('/enterGame', async (req: Request, res: Response) => {
  try {
    const { txId } = req.body;

    if (!txId) {
      return res.status(400).json({ error: 'Missing required field: txId' });
    }

    console.log('Entering game with transaction:', txId);
    const result = await performTx(txId, io);
    
    if (result) {
      return res.json({ success: true });
    } else {
      return res.status(500).json({ error: 'Failed to process transaction' });
    }
  } catch (error) {
    console.error('Error in enterGame:', error);
    return res.status(500).json({ error: 'Internal server error' });
  }
});


app.get('/getRecentGame', async (_req: Request, res: Response) => {
  try {
    const pdaData = await getLastPdaIx();
    
    if (!pdaData) {
      return res.json({
        pda: "",
        endTimestamp: 0,
        players: []
      });
    }

    const pdaAddress = pdaData.pda;
    let gameData = null;
    
    if (pdaAddress && pdaAddress !== "") {
      try {
        gameData = await getResult(new PublicKey(pdaAddress));
      } catch (error) {
        console.error('Error fetching game result:', error);
      }
    }

    const result = {
      pda: pdaAddress || "",
      endTimestamp: pdaData.endTime || 0,
      players: gameData || []
    };

    return res.json(result);
  } catch (error) {
    console.error('Error in getRecentGame:', error);
    return res.status(500).json({ error: 'Internal server error' });
  }
});

// Start server
server.listen(port, () => {
  console.log(`🚀 Server is listening on port ${port}`);
  console.log(`📡 Solana Network: ${SOLANA_NETWORK}`);
  console.log(`🔗 Program ID: ${PROGRAM_ID}`);
});

