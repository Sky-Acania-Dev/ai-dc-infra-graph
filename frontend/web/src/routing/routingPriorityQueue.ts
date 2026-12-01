/** Small binary heap for local route searches; avoids sorting the whole frontier per node. */
export class RoutingPriorityQueue<T> {
  private values: T[] = [];
  private readonly compare: (a:T,b:T)=>number;
  constructor(compare: (a:T,b:T)=>number) {this.compare=compare;}
  get size() {return this.values.length;}
  push(value:T) {
    let index=this.values.length;
    this.values.push(value);
    while (index>0) {
      const parent=(index-1)>>1;
      if (this.compare(this.values[parent],value)<=0) break;
      this.values[index]=this.values[parent];index=parent;
    }
    this.values[index]=value;
  }
  pop():T {
    const result=this.values[0],last=this.values.pop()!;
    if (!this.values.length) return result;
    let index=0;
    while (index*2+1<this.values.length) {
      let child=index*2+1;
      if (child+1<this.values.length && this.compare(this.values[child+1],this.values[child])<0) child++;
      if (this.compare(last,this.values[child])<=0) break;
      this.values[index]=this.values[child];index=child;
    }
    this.values[index]=last;
    return result;
  }
}
