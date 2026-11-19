// 程序化环境球 → PMREM，给 PBR 材质提供柔和的房间间接光
import * as THREE from 'three';
import { makeEnvTexture } from '../paper/texture.js';

export function buildEnvironment(renderer) {
  const envTex = makeEnvTexture();
  const pmrem = new THREE.PMREMGenerator(renderer);
  pmrem.compileEquirectangularShader();
  const rt = pmrem.fromEquirectangular(envTex);
  pmrem.dispose();
  envTex.dispose();
  return rt.texture;
}
