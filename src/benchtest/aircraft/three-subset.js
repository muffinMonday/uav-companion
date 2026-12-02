// The only classes of three.js the aircraft preview uses, re-exported so the lazy chunk contains just these (the package is side-effect free).
// This module is imported only through a dynamic import() in viewer.js, so three.js is fetched only when the preview is shown.
export {
  AmbientLight, BoxGeometry, CanvasTexture, CatmullRomCurve3, Color, ConeGeometry, CylinderGeometry, DirectionalLight, DoubleSide, Euler, GridHelper,
  Group, HemisphereLight, Mesh, MeshBasicMaterial, MeshLambertMaterial, PerspectiveCamera, Quaternion, Raycaster, Scene, SphereGeometry, Sprite,
  SpriteMaterial, SRGBColorSpace, TorusGeometry, TubeGeometry, Vector2, Vector3, WebGLRenderer, PlaneGeometry,
} from 'three';
