import '../../src/theme.css';
import { setTheme } from '../../src/theme';
import { createRoot } from 'react-dom/client';
import App from './App';
import './mobile.css';

setTheme('system'); // l'app segue sempre il tema chiaro/scuro del telefono

createRoot(document.getElementById('root')).render(<App />);
