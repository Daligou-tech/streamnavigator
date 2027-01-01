import handler from '../../api/cleanup-staging-uploads.js';
import { job } from '../node-handler.mjs';

export default job(handler);
export const config = { schedule: '0 4 * * *' };
