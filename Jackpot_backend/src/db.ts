import mongoose from "mongoose";
import { msgModel } from "./model/msg_manager";
import { gameModel } from "./model/game_pool";
import { claimReward, getResult } from "./script";
import { PublicKey } from "@solana/web3.js";
import { Server } from "socket.io";
import { FIRST_COOLDOWN, NEXT_COOLDOWN } from "../config";
import dotenv from 'dotenv';

dotenv.config();

const DB_CONNECTION = process.env.DB_CONNECTION;
let endTimer: NodeJS.Timeout | null = null;
let newTimer: NodeJS.Timeout | null = null;

export const init = async (): Promise<void> => {
  if (!DB_CONNECTION) {
    console.warn('DB_CONNECTION not set, skipping database initialization');
    return;
  }

  // Check if already connected
  if (mongoose.connection.readyState === 1) {
    return;
  }

  try {
    await mongoose.connect(DB_CONNECTION);
    console.log('✅ MongoDB database connected');
  } catch (error) {
    console.error('❌ MongoDB connection error:', error);
    throw error;
  }
}

interface PdaData {
  pda: string;
  endTime: number;
}

export const getLastPda = async (): Promise<PdaData> => {
  try {
    const games = await gameModel.find().sort({ _id: -1 }).limit(1);
    
    if (!games || games.length === 0) {
      return { pda: "", endTime: -1 };
    }

    const latestGame = games[0];
    const currentTime = new Date().getTime();
    
    if (currentTime >= latestGame.end_timestamp) {
      return { pda: "", endTime: -1 };
    }

    return {
      pda: latestGame.game_pool || "",
      endTime: latestGame.end_timestamp || -1
    };
  } catch (error) {
    console.error('Error in getLastPda:', error);
    return { pda: "", endTime: -1 };
  }
}

export const getLastMessage = async () => {
  try {
    const messages = await msgModel.find().sort({ _id: -1 }).limit(50);
    return messages.map(msg => ({
      user_name: msg.user_name,
      message: msg.message,
      timestamp: msg.timestamp
    }));
  } catch (error) {
    console.error('Error in getLastMessage:', error);
    return [];
  }
}

export const addMessage = async (user_name: string, msg: string): Promise<boolean> => {
  try {
    const timestamp = new Date().getTime();
    const newMessage = new msgModel({
      user_name,
      message: msg,
      timestamp
    });

    await newMessage.save();
    console.log('✅ Message saved successfully');
    return true;
  } catch (error) {
    console.error('Error in addMessage:', error);
    return false;
  }
}

export const createGame = async (
  startTimestamp: number,
  gamePool: string,
  io: Server
): Promise<void> => {
  try {
    const newGame = new gameModel({
      start_timestamp: startTimestamp,
      game_pool: gamePool,
      entrants: 1,
      end_timestamp: 0
    });

    await newGame.save();
    console.log('✅ Game created successfully:', gamePool);

    const gameResult = await getResult(new PublicKey(gamePool));
    io.emit("startGame", gamePool, 0, gameResult || []);
  } catch (error) {
    console.error('Error in createGame:', error);
    throw error;
  }
}

export const enterGame = async (
  signer: string,
  gamePool: string,
  io: Server
): Promise<void> => {
  try {
    const currentTime = new Date().getTime();
    const filter = { game_pool: gamePool };
    const gameResult = await getResult(new PublicKey(gamePool));
    const games = await gameModel.find(filter);

    if (!games || games.length === 0) {
      console.error('Game not found:', gamePool);
      return;
    }

    const game = games[0];
    let endTimestamp = 0;

    // Check if this is the first player (only one player in game)
    const isFirstPlayer = gameResult && gameResult.length === 1 && signer === gameResult[0].player;

    if (!isFirstPlayer) {
      if (game.entrants === 1) {
        endTimestamp = currentTime + FIRST_COOLDOWN;
      } else {
        endTimestamp = game.end_timestamp + NEXT_COOLDOWN;
      }

      const update = {
        end_timestamp: endTimestamp,
        entrants: game.entrants + 1
      };

      await gameModel.findOneAndUpdate(filter, update, { new: true });
      console.log('✅ Game updated in database');
    }

    // Set up timers for game end and new game
    if (endTimestamp !== 0) {
      if (endTimer) clearTimeout(endTimer);
      if (newTimer) clearTimeout(newTimer);

      const timeUntilEnd = endTimestamp - new Date().getTime();

      endTimer = setTimeout(async () => {
        console.log('🎰 Claiming reward for game:', gamePool);
        try {
          await claimReward(new PublicKey(gamePool), io);
        } catch (error) {
          console.error('Error claiming reward:', error);
        }
      }, timeUntilEnd);

      newTimer = setTimeout(() => {
        console.log('🆕 New game ready');
        io.emit("newGameReady", 0, []);
      }, timeUntilEnd + 6000);
    }

    const updatedGameResult = await getResult(new PublicKey(gamePool));
    io.emit("endTimeUpdated", gamePool, endTimestamp, updatedGameResult || []);

  } catch (error) {
    console.error('Error in enterGame:', error);
    throw error;
  }
}