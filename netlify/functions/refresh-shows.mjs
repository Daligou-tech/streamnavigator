import handler from '../../api/refresh-shows.js';
import { job } from '../node-handler.mjs';

export default job(handler);
export const config = { schedule: '0 13 * * *' };
