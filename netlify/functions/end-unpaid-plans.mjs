import handler from '../../api/end-unpaid-plans.js';
import { job } from '../node-handler.mjs';

export default job(handler);
export const config = { schedule: '0 12 * * *' };
