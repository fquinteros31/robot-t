export interface DropSample {time:number;price:number;}
// Monotonic queue: retain only prices that can become the maximum as older ones expire.
// The left edge is inclusive; no prices before the current wait are synthesized.
export function updateDropWindow(queue:DropSample[],time:number,price:number,windowMs:number):number {
  while(queue.length&&queue[0].time<time-windowMs)queue.shift();
  while(queue.length&&queue.at(-1)!.price<=price)queue.pop();
  queue.push({time,price});return queue[0].price;
}
