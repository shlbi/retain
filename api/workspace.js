import { waitUntil } from '@vercel/functions';
import { createHandler } from '../server/workspace-handler.js';

export default createHandler({defer: waitUntil});
