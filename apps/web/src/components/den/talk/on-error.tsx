import { Component, type ReactNode } from "react";

/** Shows something simpler when what is in it can't be rendered. */
export class OnError extends Component<
  { show: ReactNode; children: ReactNode },
  { hasFailed: boolean }
> {
  override state = { hasFailed: false };
  static getDerivedStateFromError() {
    return { hasFailed: true };
  }
  override render() {
    return this.state.hasFailed ? this.props.show : this.props.children;
  }
}
