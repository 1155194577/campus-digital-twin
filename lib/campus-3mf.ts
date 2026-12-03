import { strToU8, zipSync } from "fflate";
import { buildCampusColorMeshes, type PrintBounds, type PrintOptions } from "./campus-stl.ts";
import type { Campus } from "./types";

const materials = [
  { name: "Roads and terrain", color: "#4B5563" },
  { name: "Buildings", color: "#EABF80" },
  { name: "Water", color: "#4295CF" },
  { name: "Parks and vegetation", color: "#58A16C" },
];
const declaration = '<?xml version="1.0" encoding="UTF-8"?>';
const materialGroupId = 5;
const assemblyId = 6;
const identityMatrix = "1 0 0 0 0 1 0 0 0 0 1 0 0 0 0 1";

export async function buildCampus3MF(campus: Campus, bounds: PrintBounds, options: PrintOptions = {}) {
  const { depth, meshes } = await buildCampusColorMeshes(campus, bounds, options);
  const objects: string[] = [], components: string[] = [], parts: string[] = [];
  const southEdge = Math.fround(depth);

  meshes.forEach((mesh, index) => {
    if (!mesh) return;
    const { vertProperties, triVerts } = mesh;
    const { name } = materials[index];
    const id = index + 1;
    const vertices: string[] = [], triangles: string[] = [];
    for (let i = 0; i < vertProperties.length; i += 3) {
      vertices.push(`<vertex x="${vertProperties[i]}" y="${southEdge - vertProperties[i + 1]}" z="${vertProperties[i + 2]}"/>`);
    }
    for (let i = 0; i < triVerts.length; i += 3) {
      triangles.push(`<triangle v1="${triVerts[i]}" v2="${triVerts[i + 2]}" v3="${triVerts[i + 1]}"/>`);
    }
    objects.push(`<object id="${id}" name="${name}" type="model" pid="${materialGroupId}" pindex="${index}"><mesh>
      <vertices>${vertices.join("")}</vertices><triangles>${triangles.join("")}</triangles>
    </mesh></object>`);
    components.push(`<component objectid="${id}"/>`);
    parts.push(`<part id="${id}" subtype="normal_part">
      <metadata key="name" value="${name}"/>
      <metadata key="extruder" value="${id}"/>
      <metadata key="matrix" value="${identityMatrix}"/>
    </part>`);
  });

  const model = `${declaration}
<model unit="millimeter" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02" xmlns:m="http://schemas.microsoft.com/3dmanufacturing/material/2015/02">
  <metadata name="Title">Campus Atlas map</metadata>
  <resources>
    <m:colorgroup id="${materialGroupId}">${materials.map(({ color }) => `<m:color color="${color}"/>`).join("")}</m:colorgroup>
    ${objects.join("")}
    <object id="${assemblyId}" name="Campus Atlas map" type="model"><components>${components.join("")}</components></object>
  </resources>
  <build><item objectid="${assemblyId}"/></build>
</model>`;
  const settings = `${declaration}
<config>
  <object id="${assemblyId}">
    <metadata key="name" value="Campus Atlas map"/>
    <metadata key="extruder" value="1"/>
    ${parts.join("")}
  </object>
  <plate>
    <metadata key="plater_id" value="1"/>
    <model_instance>
      <metadata key="object_id" value="${assemblyId}"/>
      <metadata key="instance_id" value="0"/>
      <metadata key="identify_id" value="1"/>
    </model_instance>
  </plate>
</config>`;
  const types = `${declaration}
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml"/>
  <Default Extension="config" ContentType="text/plain"/>
</Types>`;
  const relationships = `${declaration}
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Target="/3D/3dmodel.model" Id="rel-1" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel"/>
</Relationships>`;

  return {
    data: zipSync({
      "[Content_Types].xml": strToU8(types),
      "_rels/.rels": strToU8(relationships),
      "3D/3dmodel.model": strToU8(model),
      "Metadata/model_settings.config": strToU8(settings),
    }),
    filename: options.filename ?? `${campus.id}-print.3mf`,
  };
}
