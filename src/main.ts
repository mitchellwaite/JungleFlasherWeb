import './forms/theme.css';
import { APP_TITLE } from './app/title';
import { createWindow } from './forms/window';
import { Form1 } from './generated/ui';

// Phase 0: the main window, empty, at Form1's client size. Phase 1 fills it.
const { width, height } = Form1.props.ClientSize;
const icon = Form1.props.Icon.url;
const main = createWindow({
  title: APP_TITLE,
  icon,
  clientWidth: width,
  clientHeight: height,
  maximizeBox: Form1.props.MaximizeBox,
});
document.body.append(main.element);
document.title = APP_TITLE;

const favicon = document.createElement('link');
favicon.rel = 'icon';
favicon.href = icon;
document.head.append(favicon);
