
import * as anchor from '@project-serum/anchor';
import { Program, Wallet } from '@project-serum/anchor';
import { addMessage, enterGame, getLastMessage, getLastPda, init, createGame } from './db';
import {
    Connection,
    PartiallyDecodedInstruction,
    ParsedInstruction,
    Keypair,
    PublicKey,
    SystemProgram,
    Transaction
} from '@solana/web3.js';
import { bs58 } from '@project-serum/anchor/dist/cjs/utils/bytes';
import { IDL as Jackpot } from './jackpot';
import WalletSeed from './backend-wallet.json';
import { Server } from 'socket.io';
import dotenv from 'dotenv';

dotenv.config();

// Configuration
export const SOLANA_MAINNET = process.env.SOLANA_MAINNET || "https://api.mainnet-beta.solana.com";
export const SOLANA_DEVNET = process.env.SOLANA_DEVNET || "https://api.devnet.solana.com";
export const solConnection = new Connection(
    process.env.SOLANA_NETWORK === 'mainnet' ? SOLANA_MAINNET : SOLANA_DEVNET,
    "confirmed"
);
export const VAULT_SEED = "vault-authority";
export const PROGRAM_ID = process.env.PROGRAM_ID || "E13jNxzoQbUuyaZ9rYJUdRAirYZKU75NJNRV9CHdDhHE";


const programId = new anchor.web3.PublicKey(PROGRAM_ID);

const wallet = new Wallet(
    Keypair.fromSecretKey(Uint8Array.from(WalletSeed), { skipValidation: true })
);
const newProvider = new anchor.AnchorProvider(solConnection, wallet, {});
var program = new anchor.Program(Jackpot, programId, newProvider) as Program;

// Instruction discriminators (first 8 bytes of instruction data)
export const INSTRUCTION_DISCRIMINATORS = {
    INITIALIZE: 'WPNHsFPy',
    PLAY_GAME: '4QUPibxi',
    ENTER_GAME: 'LUcdzUyn',
    CLAIM_REWARD: '2uH66Ws3'
} as const;

export const NONCE_LIST = [
    INSTRUCTION_DISCRIMINATORS.INITIALIZE,
    INSTRUCTION_DISCRIMINATORS.PLAY_GAME,
    INSTRUCTION_DISCRIMINATORS.ENTER_GAME,
    INSTRUCTION_DISCRIMINATORS.CLAIM_REWARD
];


export const getLastPdaIx = async () => {
    try {
        init();
        const result = await getLastPda();
        return result;
    } catch (error) {
        console.error('Error in getLastPdaIx:', error);
        return null;
    }
}

export const getLastMsgIx = async () => {
    try {
        init();
        const result = await getLastMessage();
        return result;
    } catch (error) {
        console.error('Error in getLastMsgIx:', error);
        return null;
    }
}

export const addMessageIx = async (user_name: string, msg: string) => {
    try {
        init();
        const result = await addMessage(user_name, msg);
        return result;
    } catch (error) {
        console.error('Error in addMessageIx:', error);
        return false;
    }
}


export const performTx = async (txId: string, io: Server) => {
    const MAX_RETRIES = 30; // 30 seconds max wait time
    const RETRY_DELAY = 1000; // 1 second

    try {
        for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
            await sleep(RETRY_DELAY);
            const txInfo = await getDataFromSignature(txId);
            
            if (txInfo !== undefined) {
                init();
                const transactionType = txInfo.type;

                switch (transactionType) {
                    case 'PlayGame':
                        await createGame(txInfo.time, txInfo.gamePool, io);
                        break;
                    case 'EnterGame':
                        await enterGame(txInfo.signer, txInfo.gamePool, io);
                        break;
                    case 'ClaimReward':
                        // Claim reward logic handled elsewhere
                        break;
                    default:
                        console.warn(`Unknown transaction type: ${transactionType}`);
                }

                return true;
            }
        }

        console.error(`Transaction ${txId} not found after ${MAX_RETRIES} attempts`);
        return false;
    } catch (error) {
        console.error('Error in performTx:', error);
        return false;
    }
}


interface TransactionInfo {
    type: 'Initialize' | 'PlayGame' | 'EnterGame' | 'ClaimReward';
    signer?: string;
    gamePool?: string;
    amount?: string;
    time?: number;
    winner?: string;
}

export const getDataFromSignature = async (sig: string): Promise<TransactionInfo | undefined> => {
    try {
        const tx = await solConnection.getParsedTransaction(sig, 'finalized');
        
        if (!tx || tx.meta?.err) {
            return undefined;
        }

        const instructions = tx.transaction.message.instructions;
        let instructionHash = "";
        let instructionIndex = -1;
        let discriminatorIndex = -1;

        // Find the instruction with matching discriminator
        for (let i = 0; i < instructions.length; i++) {
            const instruction = instructions[i] as PartiallyDecodedInstruction;
            const data = instruction.data;
            
            if (data) {
                for (let j = 0; j < NONCE_LIST.length; j++) {
                    if (data.slice(0, 8) === NONCE_LIST[j]) {
                        instructionHash = data;
                        instructionIndex = i;
                        discriminatorIndex = j;
                        break;
                    }
                }
                if (discriminatorIndex > -1) break;
            }
        }

        if (instructionIndex === -1 || discriminatorIndex === -1) {
            return undefined;
        }

        const instruction = instructions[instructionIndex] as PartiallyDecodedInstruction;
        const accountKeys = instruction.accounts;
        const signer = accountKeys[0].toBase58();
        const gamePda = accountKeys[1].toBase58();

        console.log(`Processing ${NONCE_LIST[discriminatorIndex]} instruction, gamePda: ${gamePda}`);

        switch (discriminatorIndex) {
            case 0: // Initialize
                return { type: "Initialize" };
            
            case 1: // PlayGame
            case 2: { // EnterGame
                const bytes = bs58.decode(instructionHash);
                const amountBytes = bytes.slice(8, 16).reverse();
                const amount = new anchor.BN(amountBytes).toNumber().toString();

                return {
                    signer,
                    gamePool: gamePda,
                    amount,
                    time: tx.blockTime || undefined,
                    type: discriminatorIndex === 1 ? "PlayGame" : "EnterGame",
                };
            }
            
            case 3: { // ClaimReward
                const innerInstructions = tx.meta?.innerInstructions?.[0]?.instructions;
                let amount = "0";
                
                if (innerInstructions && innerInstructions.length > 0) {
                    const innerInstruction = innerInstructions[0] as ParsedInstruction;
                    if (innerInstruction.parsed?.info?.lamports) {
                        amount = innerInstruction.parsed.info.lamports.toString();
                    }
                }

                return {
                    signer,
                    gamePool: gamePda,
                    winner: accountKeys[2]?.toBase58(),
                    amount,
                    type: "ClaimReward",
                };
            }
            
            default:
                return undefined;
        }
    } catch (error) {
        console.error('Error parsing transaction signature:', error);
        return undefined;
    }
}

export const claimReward = async (pda: PublicKey, io: Server) => {
    const tx = await createClaimRewardTx(wallet.publicKey, pda, io);
    const txId = await newProvider.sendAndConfirm(tx, [], { commitment: "confirmed" });
    console.log("Signature:", txId);
}

export const createClaimRewardTx = async (
    userAddress: PublicKey,
    gamePool: PublicKey,
    io: Server
) => {

    const [solVault, bump] = await PublicKey.findProgramAddress(
        [Buffer.from(VAULT_SEED)],
        programId
    );
    const state = await getStateByKey(gamePool);
    const totalDeposit = state.totalDeposit.toNumber();
    const randPosition = state.rand.toNumber() % totalDeposit;
    let total = randPosition;

    let valid = 0;
    let index = 0;
    for (let i = 0; i < state.depositAmounts.length; i++) {
        if (total > state.depositAmounts[i].toNumber()) {
            total -= state.depositAmounts[i].toNumber();
        } else {
            index = i;
            valid = 1;
            break;
        }
    }
    if (valid != 1) return;
    io.emit("gameEnded", {
        winner: state.entrants[index].toBase58(),
        resultHeight: randPosition / totalDeposit
    }
    );
    const tx = new Transaction();

    tx.add(program.instruction.claimReward(
        bump, {
        accounts: {
            admin: userAddress,
            gamePool,
            winner: state.entrants[index],
            solVault,
            systemProgram: SystemProgram.programId,
        },
        instructions: [],
        signers: [],
    }));

    return tx;

}

export const getResult = async (
    gameKey: PublicKey
) => {
    try {
        const firstResult = await getStateByKey(gameKey);
        const gameInfo = [];
        for (let i = 0; i < firstResult.entrants.length; i++) {
            gameInfo.push({
                player: firstResult.entrants[i].toBase58(),
                amount: firstResult.depositAmounts[i].toNumber()
            })
        }
        return gameInfo;
    } catch {
        return null;
    }
}

export const getStateByKey = async (
    gameKey: PublicKey
): Promise<GamePool | null> => {
    try {
        const gameState = await program.account.gamePool.fetch(gameKey);
        return gameState as unknown as GamePool;
    } catch {
        return null;
    }
}

export const sleep = (time: number): Promise<void> => {
    return new Promise(resolve => setTimeout(resolve, time));
}


export interface GamePool {
    startTs: anchor.BN,
    rand: anchor.BN,
    totalDeposit: anchor.BN,
    claimed: anchor.BN,
    winner: PublicKey,
    entrants: PublicKey[],
    depositAmounts: anchor.BN[]
}