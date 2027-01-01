import handler from '../../api/cleanup-expired-documents.js';
import { job } from '../node-handler.mjs';

export default job(handler);
export const config = { schedule: '30 4 * * *' };
