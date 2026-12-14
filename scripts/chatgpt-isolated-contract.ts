// Explicit isolated typecheck only; not part of the app build or its runtime imports.
import type { CredentialEncryption, StreamResponseOptions, ChatGPTClient } from '../.local/chatgpt-057-sdk/sign-in-with-chatgpt-devkit-0a36fefeb913055c8c7a1a29b63d82b96b2e841a/packages/local/src/types.js';
import { WindowsCredentialEncryption } from '../packages/talent/src/windows-credentials.js';
import { syntheticDevKitOptions, completedSyntheticDevKitResult } from '../packages/talent/src/chatgpt-preparation.js';

export const encryption: CredentialEncryption = new WindowsCredentialEncryption();
export const syntheticOptions: StreamResponseOptions = syntheticDevKitOptions('synthetic-model');
export const acceptCompleted: (result: Awaited<ReturnType<ChatGPTClient['streamResponse']>>) => string = completedSyntheticDevKitResult;