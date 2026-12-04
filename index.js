import { registerRootComponent } from "expo";
import "./src/location"; // registers the background task at module scope
import App from "./src/App";
registerRootComponent(App);
